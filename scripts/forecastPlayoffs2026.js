#!/usr/bin/env node

/**
 * 2026 playoff round 1 forecast (weeks 14 + 15) for ESPN league 26867.
 *
 * Austin (1 seed) picks his round 1 opponent from seeds 2-4. This script pulls
 * live ESPN data, takes each team's lineup for weeks 14-17 (the set ESPN lineup
 * for SET_LINEUP_WEEKS, the best projected one otherwise), Monte Carlo simulates
 * the two-week totals and writes public/fantasy-playoff-forecast-2026.json for
 * the Analytics tab.
 *
 * Usage: ESPN_S2=... ESPN_SWID={...} node scripts/forecastPlayoffs2026.js [seed]
 * Optional env: FORECAST_AS_OF (ISO time to run as of, for a repeatable run),
 *               FORECAST_OUT (write the JSON somewhere other than public/).
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const { ESPN_S2, SWID } = require('./lib/espnAuth');
const { mean, sd, round1, mulberry32, normalSampler, playProbability, offenseMean, unknownNames, lagOneCorrelation } = require('./lib/forecastModel');

const LEAGUE_ID = 26867;
const SEASON = 2026;
const HOST = 'lm-api-reads.fantasy.espn.com';

const AUSTIN = 10;
const OPPONENTS = [2, 6, 3]; // Alec (seed 2), Aidan (seed 3), Michael Eaton (seed 4)
const TEAMS = [AUSTIN, ...OPPONENTS];
// Week being forecast from now: earlier weeks are final and use actual scores; statuses are for this week
const CURRENT_WEEK = 14;
const HISTORY_WEEKS = Array.from({ length: CURRENT_WEEK - 1 }, (_, i) => i + 1);
const ROUND1 = [14, 15];
const ROUND2 = [16, 17];
const ALL_WEEKS = Array.from({ length: 17 }, (_, i) => i + 1);

const SIMS = 20000;
const SEED = Number(process.argv[2]) || 2026;
const TIEBREAK_GAP = 0.03;
const INACTIVES_LEAD_MS = 90 * 60 * 1000; // game-time decisions are known ~90 min before kickoff
const GAME_LENGTH_MS = 4 * 60 * 60 * 1000; // a game is treated as final this long after kickoff
// The run's clock: decides which games have kicked off. Pin it with FORECAST_AS_OF to repeat a run.
const NOW = process.env.FORECAST_AS_OF ? Date.parse(process.env.FORECAST_AS_OF) : Date.now();
if (Number.isNaN(NOW)) throw new Error(`FORECAST_AS_OF is not a date: ${process.env.FORECAST_AS_OF}`);

// Model knobs (agreed in the planning session)
const W_SEASON = 0.6;
const W_LAST4 = 0.4;
const W_ESPN = 0.75; // offense: three-quarters ESPN projection, one-quarter form x matchup (raised from 0.5 after the weeks 5-13 backtest, scripts/gradeProjections2026.js)
const MATCHUP_SHRINK = 0.5; // pull defense-vs-position multiplier halfway to 1.0
const SPREAD_SHRINK = 0.5; // team spread target: halfway between its own and the league's projection-miss SD
const CARRYOVER_SHRINK = 0.5; // week-to-week carryover of projection misses: measured this season, pulled halfway to 0
const MIN_CV = 0.4; // offensive player SD floor as a share of his mean
const PLAY_PROB = { QUESTIONABLE: 0.7, DOUBTFUL: 0.25, OUT: 0, INJURY_RESERVE: 0, SUSPENSION: 0 };
// Manual chance-of-playing overrides from practice reports, by player name and week.
// e.g. { 'Matthew Stafford': { 14: 0.95, 15: 0.95 } } after a full practice.
const PLAY_PROB_OVERRIDES = {
  'Davante Adams': { 15: 0.2 }, // McVay: IR practice window not opened in week 14 (AP, Dec 7)
  'Jahmyr Gibbs': { 14: 0 }, // low ankle sprain: ruled out for week 14 (Dec 13)
  'Tee Higgins': { 14: 0.85 }, // hamstring, limited Wed after missing week 13 (Dec 9); says it "feels great", expects to play Sunday (Dec 10)
  'Matthew Stafford': { 14: 1 }, // full practice Wed (Dec 9)
  "D'Andre Swift": { 14: 0 }, // ruled out for week 14 (Dec 13)
};
// Insurance backups: a player who plays only if the starter sits (correlated, not independent).
// e.g. Lions activate Pacheco off IR if Gibbs can't go (Campbell, Dec 8). Used instead of the
// default backup when worth more. mu: points as the fill-in lead back; null = his form x matchup.
const CONDITIONAL_BACKUPS = {
  'Jahmyr Gibbs': { 14: { name: 'Isiah Pacheco', playProb: 0.9, mu: 10 } }, // no 2026 games yet; ~split with Vaki vs TEN
};
// Weeks where lineups are already set in ESPN: use each team's actual lineup instead of the best-possible one.
const SET_LINEUP_WEEKS = [14];
// Expected lineup changes not yet made in ESPN, by team id: { out: player benched, in: player started in his slot }.
const LINEUP_SWAPS = {
  // 6: [{ out: 'Makai Lemon', in: 'Pat Bryant' }], // no longer needed: Aidan set Bryant himself (Dec 10)
};

const OFFENSE_POS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE' };
const SLOT_NAMES = {
  0: 'QB', 2: 'RB', 3: 'RB/WR', 4: 'WR', 5: 'WR/TE', 6: 'TE', 7: 'OP', 8: 'DT', 9: 'DE', 10: 'LB',
  11: 'DL', 12: 'CB', 13: 'S', 14: 'DB', 15: 'DP', 16: 'D/ST', 17: 'K', 18: 'P', 19: 'HC', 23: 'FLEX',
};
// Fill single-position slots before combo/flex slots
const SLOT_ORDER = [0, 2, 4, 6, 8, 9, 10, 12, 13, 16, 17, 18, 19, 5, 3, 11, 14, 23, 7, 15];

// ---------- HTTP ----------

function get(apiPath, filter) {
  return new Promise((resolve, reject) => {
    const headers = { Accept: 'application/json', Cookie: `espn_s2=${ESPN_S2}; SWID=${SWID}` };
    if (filter) headers['X-Fantasy-Filter'] = JSON.stringify(filter);
    const req = https.request({ hostname: HOST, path: apiPath, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${apiPath}`));
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error(`Bad JSON for ${apiPath}: ${e.message}`)); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(); reject(new Error(`Timeout ${apiPath}`)); });
    req.end();
  });
}

const leaguePath = (q) => `/apis/v3/games/ffl/seasons/${SEASON}/segments/0/leagues/${LEAGUE_ID}?${q}`;

// ---------- Main ----------

async function main() {
  console.log('Fetching league, rosters and pro schedules...');
  const league = await get(leaguePath(`view=mRoster&view=mTeam&view=mSettings&scoringPeriodId=${CURRENT_WEEK}`));
  const pro = await get(`/apis/v3/games/ffl/seasons/${SEASON}?view=proTeamSchedules_wl`);

  const slotCounts = Object.fromEntries(
    Object.entries(league.settings.rosterSettings.lineupSlotCounts)
      .map(([k, v]) => [Number(k), v])
      .filter(([k, v]) => v > 0 && k !== 20 && k !== 21)
  );

  // Pro teams: abbrev, bye, opponent per week
  const proTeams = {};
  for (const t of pro.settings.proTeams) {
    const opp = {};
    const gameDate = {};
    for (const [wk, games] of Object.entries(t.proGamesByScoringPeriod || {})) {
      const g = games[0];
      opp[Number(wk)] = g.homeProTeamId === t.id ? g.awayProTeamId : g.homeProTeamId;
      gameDate[Number(wk)] = g.date;
    }
    proTeams[t.id] = { abbrev: t.abbrev, bye: t.byeWeek, opp, gameDate };
  }
  const abbrev = (id) => (proTeams[id] ? proTeams[id].abbrev : 'FA');

  const members = Object.fromEntries((league.members || []).map((m) => [m.id, `${m.firstName} ${m.lastName}`.trim()]));
  const teams = {};
  for (const t of league.teams) {
    if (!TEAMS.includes(t.id)) continue;
    teams[t.id] = {
      id: t.id,
      name: (t.name || `${t.location} ${t.nickname}`).trim(),
      owner: members[(t.owners || [])[0]] || `Team ${t.id}`,
      seed: t.playoffSeed,
      record: `${t.record.overall.wins}-${t.record.overall.losses}`,
      pointsFor: round1(t.record.overall.pointsFor),
      roster: t.roster.entries.map((e) => {
        const p = e.playerPoolEntry.player;
        return {
          id: p.id,
          name: p.fullName,
          posId: p.defaultPositionId,
          proTeamId: p.proTeamId,
          eligible: p.eligibleSlots,
          injuryStatus: p.injuryStatus || e.injuryStatus || 'ACTIVE',
          onIR: e.lineupSlotId === 21,
          lineupSlotId: e.lineupSlotId,
        };
      }),
    };
  }
  const rosterIds = Object.values(teams).flatMap((t) => t.roster.map((p) => p.id));
  // A misspelled name in the manual settings would otherwise be ignored silently
  const rosterNames = new Set(Object.values(teams).flatMap((t) => t.roster.map((p) => p.name)));
  const settingNames = [
    ...Object.keys(PLAY_PROB_OVERRIDES),
    ...Object.entries(CONDITIONAL_BACKUPS).flatMap(([name, byWeek]) => [name, ...Object.values(byWeek).map((cb) => cb.name)]),
  ];
  const unknown = unknownNames(settingNames, rosterNames);
  if (unknown.length) throw new Error(`Not on any forecast team's roster (check PLAY_PROB_OVERRIDES / CONDITIONAL_BACKUPS): ${unknown.join(', ')}`);

  // ESPN injury details: expected return date and out-for-season flag (kona_playercard view)
  const cards = await get(leaguePath(`view=kona_playercard&scoringPeriodId=${CURRENT_WEEK}`), { players: { filterIds: { value: rosterIds } } });
  const injuryDetails = Object.fromEntries(cards.players.map((pl) => [pl.player.id, pl.player.injuryDetails || null]));
  for (const t of Object.values(teams)) {
    for (const p of t.roster) {
      const d = injuryDetails[p.id];
      p.outForSeason = !!(d && d.outForSeason);
      // [y, m, d] -> ms at the start of that day, US Eastern (UTC-5 in December)
      p.returnDate = d && d.expectedReturnDate ? Date.UTC(d.expectedReturnDate[0], d.expectedReturnDate[1] - 1, d.expectedReturnDate[2], 5) : null;
    }
  }

  // Weekly player stats: offense pool (for defense-vs-position) + all rostered players
  const weekly = {}; // playerId -> { actual: {wk: pts}, proj: {wk: pts}, actualTeam: {wk: proTeamId} }
  const record = (pl, wk) => {
    const p = pl.player;
    const w = (weekly[p.id] = weekly[p.id] || { posId: p.defaultPositionId, proTeamId: p.proTeamId, actual: {}, proj: {}, actualTeam: {} });
    for (const s of p.stats || []) {
      if (s.scoringPeriodId !== wk || s.seasonId !== SEASON || s.statSplitTypeId !== 1) continue;
      if (s.statSourceId === 0) { w.actual[wk] = s.appliedTotal; if (s.proTeamId) w.actualTeam[wk] = s.proTeamId; }
      if (s.statSourceId === 1) w.proj[wk] = s.appliedTotal;
    }
  };
  for (const wk of ALL_WEEKS) {
    process.stdout.write(`  stats week ${wk}\r`);
    if (wk < CURRENT_WEEK) {
      const pool = await get(leaguePath(`view=kona_player_info&scoringPeriodId=${wk}`), {
        players: { filterSlotIds: { value: [0, 2, 4, 6] }, filterStatsForSplitTypeIds: { value: [1] }, limit: 1200, sortPercOwned: { sortPriority: 1, sortAsc: false } },
      });
      pool.players.forEach((pl) => record(pl, wk));
    }
    const mine = await get(leaguePath(`view=kona_player_info&scoringPeriodId=${wk}`), {
      players: { filterIds: { value: rosterIds }, filterStatsForSplitTypeIds: { value: [1] } },
    });
    mine.players.forEach((pl) => record(pl, wk));
  }
  console.log('');

  // Team history from box scores: weekly totals + starters actual vs projected
  // Scoring week -> matchup period (a two-week playoff round is one matchup period)
  const periodOf = {};
  for (const [period, wks] of Object.entries(league.settings.scheduleSettings.matchupPeriods || {})) {
    for (const wk of wks) periodOf[wk] = Number(period);
  }
  const history = Object.fromEntries(TEAMS.map((id) => [id, { scores: [], actual: {}, misses: [], defMisses: [] }]));
  const leagueMisses = []; // actual minus ESPN-projected starters total, every team-week in the league
  const missByTeam = {}; // teamId -> [miss by week index], every team in the league
  for (const wk of HISTORY_WEEKS) {
    process.stdout.write(`  box scores week ${wk}\r`);
    const box = await get(leaguePath(`view=mMatchupScore&view=mBoxscore&scoringPeriodId=${wk}`));
    for (const m of box.schedule.filter((x) => x.matchupPeriodId === (periodOf[wk] || wk))) {
      for (const side of [m.home, m.away]) {
        if (!side) continue;
        const h = history[side.teamId];
        const entries = (side.rosterForCurrentScoringPeriod || { entries: [] }).entries.filter((e) => e.lineupSlotId !== 20 && e.lineupSlotId !== 21);
        let actual = 0, projected = 0, defActual = 0, defProjected = 0;
        for (const e of entries) {
          const p = e.playerPoolEntry.player;
          const a = e.playerPoolEntry.appliedStatTotal || 0;
          const pr = (p.stats || []).find((s) => s.statSourceId === 1 && s.scoringPeriodId === wk && s.seasonId === SEASON && s.statSplitTypeId === 1);
          actual += a;
          projected += pr ? pr.appliedTotal : 0;
          if (!OFFENSE_POS[p.defaultPositionId]) { defActual += a; defProjected += pr ? pr.appliedTotal : 0; }
        }
        leagueMisses.push(actual - projected);
        (missByTeam[side.teamId] = missByTeam[side.teamId] || [])[wk - 1] = actual - projected;
        if (!h) continue;
        // Official score for this week; in a two-week round totalPoints covers both weeks
        const byWeek = side.pointsByScoringPeriod && side.pointsByScoringPeriod[wk];
        const official = byWeek != null ? byWeek : (league.settings.scheduleSettings.matchupPeriods || {})[periodOf[wk]]?.length > 1 ? actual : side.totalPoints;
        h.scores[wk - 1] = round1(official);
        h.actual[wk] = official;
        h.misses.push(actual - projected);
        h.defMisses.push(defActual - defProjected);
      }
    }
  }
  console.log('');

  // ---------- Defense vs position ----------
  const allowed = {}; // defTeam -> pos -> {wk: pts}
  for (const w of Object.values(weekly)) {
    const pos = OFFENSE_POS[w.posId];
    if (!pos) continue;
    for (const [wkStr, pts] of Object.entries(w.actual)) {
      const wk = Number(wkStr);
      if (wk >= CURRENT_WEEK) continue;
      const team = w.actualTeam[wk] || w.proTeamId;
      const def = proTeams[team] && proTeams[team].opp[wk];
      if (!def) continue;
      allowed[def] = allowed[def] || {};
      allowed[def][pos] = allowed[def][pos] || {};
      allowed[def][pos][wk] = (allowed[def][pos][wk] || 0) + pts;
    }
  }
  const dvp = {}; // pos -> defTeam -> { avg, rank, mult }
  for (const pos of Object.values(OFFENSE_POS)) {
    const rows = Object.keys(proTeams).filter((id) => Number(id) > 0 && allowed[id] && allowed[id][pos]).map((id) => {
      const wks = Object.values(allowed[id][pos]);
      return { id: Number(id), avg: mean(wks) };
    });
    const leagueAvg = mean(rows.map((r) => r.avg));
    rows.sort((a, b) => a.avg - b.avg); // rank 1 = stingiest, 32 = most generous
    dvp[pos] = {};
    rows.forEach((r, i) => {
      dvp[pos][r.id] = { avg: round1(r.avg), rank: i + 1, mult: 1 + MATCHUP_SHRINK * (r.avg / leagueAvg - 1) };
    });
  }

  // ---------- Player projections per week ----------
  const inProgress = new Set(); // players whose CURRENT_WEEK game has kicked off but is not yet final
  function playerWeek(p, wk) {
    const w = weekly[p.id] || { actual: {}, proj: {} };
    const pro = proTeams[p.proTeamId];
    const onBye = !pro || pro.bye === wk || !pro.opp[wk];
    const espn = w.proj[wk] || 0;
    const status = p.injuryStatus;
    const pos = OFFENSE_POS[p.posId];
    const gameDate = pro && pro.gameDate[wk];
    const override = (PLAY_PROB_OVERRIDES[p.name] || {})[wk];
    let playProb = playProbability({
      status, statusProb: PLAY_PROB, wk, currentWeek: CURRENT_WEEK, espn, offense: !!pos, onIR: p.onIR,
      returnDate: p.returnDate, gameDate, outForSeason: p.outForSeason, override, onBye,
    });

    // Games played in finished weeks. ESPN logs a 0.0 for weeks a rostered player was ruled out
    // (e.g. Kenneth Walker, weeks 10-12); a 0 with a 0 projection is a missed game, not a dud.
    const games = Object.entries(w.actual)
      .filter(([k, v]) => Number(k) < CURRENT_WEEK && !(v === 0 && !(w.proj[k] > 0)))
      .sort((a, b) => Number(a[0]) - Number(b[0])).map(([, v]) => v);
    const oppId = pro && pro.opp[wk];
    let mu, sigma, matchup = null, seasonPPG = null, last4PPG = null;

    if (pos) {
      seasonPPG = mean(games);
      last4PPG = mean(games.slice(-4));
      matchup = oppId && dvp[pos][oppId] ? dvp[pos][oppId] : { rank: null, mult: 1, avg: null };
      // ESPN projects 0 for a player it lists as out; if an override says he may play, that 0 is not a forecast
      mu = offenseMean({ espn, games, mult: matchup.mult, wSeason: W_SEASON, wLast4: W_LAST4, wEspn: W_ESPN, espnIsForecast: !(espn <= 0 && override > 0) });
      sigma = Math.max(sd(games), MIN_CV * mu);
    } else {
      mu = espn; // light treatment: ESPN projection only; variance handled at team level
      sigma = 0;
    }

    // This week's game already over: his score is known. sigmaFull keeps the spread he would have had,
    // so the team's spread target can be scaled down to the players still to play.
    const sigmaFull = sigma;
    let locked = false;
    if (wk === CURRENT_WEEK && gameDate && gameDate <= NOW) {
      if (gameDate + GAME_LENGTH_MS <= NOW) {
        locked = true;
        mu = w.actual[wk] || 0;
        sigma = 0;
        playProb = 1;
      } else {
        inProgress.add(p.name);
      }
    }
    return {
      id: p.id, name: p.name, pos: pos || 'IDP/K/DST', offense: !!pos, proTeam: abbrev(p.proTeamId),
      opp: onBye ? 'BYE' : abbrev(oppId), onBye, status, playProb,
      espn: round1(espn), mu: locked ? mu : Math.max(0, mu), sigma, sigmaFull, locked,
      seasonPPG: seasonPPG === null ? null : round1(seasonPPG),
      last4PPG: last4PPG === null ? null : round1(last4PPG),
      dvpRank: matchup && !onBye ? matchup.rank : null,
      mult: matchup && !onBye ? Math.round(matchup.mult * 100) / 100 : null,
      eligible: p.eligible, onIR: p.onIR, gameDate: onBye ? null : gameDate,
    };
  }

  // Can bench player x fill in for starter s? Only if x's game hasn't started when s is ruled out:
  // a known absence (playProb 0) can be swapped any time before x kicks off; a game-time decision
  // is known ~90 min before s's kickoff, so x must not kick off before then.
  const canSubIn = (s, x) => x.gameDate > NOW && (s.playProb <= 0 || !s.gameDate || x.gameDate >= s.gameDate - INACTIVES_LEAD_MS);

  // Best lineup on expected value; each starter gets the best unused bench backup for his slot
  function buildLineup(team, wk) {
    const players = team.roster.map((p) => playerWeek(p, wk));
    const ev = (x) => x.mu * x.playProb;
    const used = new Set();
    const starters = [];
    if (!SET_LINEUP_WEEKS.includes(wk) && players.some((x) => x.locked)) {
      throw new Error(`Week ${wk} has finished games: add it to SET_LINEUP_WEEKS so the lineups actually played are used`);
    }
    if (SET_LINEUP_WEEKS.includes(wk)) {
      // Actual ESPN lineup, plus any expected swaps
      const byName = Object.fromEntries(players.map((x) => [x.name, x]));
      const slotOf = Object.fromEntries(team.roster.map((p) => [p.id, p.lineupSlotId]));
      for (const sw of LINEUP_SWAPS[team.id] || []) {
        if (!byName[sw.out] || !byName[sw.in]) throw new Error(`Lineup swap players not on team ${team.id}: ${sw.out} / ${sw.in}`);
        if (![20, 21].includes(slotOf[byName[sw.in].id])) continue; // already starting: swap would bench him
        slotOf[byName[sw.in].id] = slotOf[byName[sw.out].id];
        slotOf[byName[sw.out].id] = 20;
      }
      for (const x of players) {
        const slot = slotOf[x.id];
        if (slot === 20 || slot === 21 || slot === undefined) continue;
        used.add(x.id);
        starters.push({ ...x, slot, slotName: SLOT_NAMES[slot] });
      }
      for (const [slot, count] of Object.entries(slotCounts)) {
        const filled = starters.filter((x) => x.slot === Number(slot)).length;
        for (let n = filled; n < count; n++) starters.push({ slot: Number(slot), slotName: SLOT_NAMES[slot], empty: true });
      }
    }
    for (const slot of SET_LINEUP_WEEKS.includes(wk) ? [] : SLOT_ORDER) {
      for (let n = 0; n < (slotCounts[slot] || 0); n++) {
        const pick = players.filter((x) => !used.has(x.id) && x.eligible.includes(slot)).sort((a, b) => ev(b) - ev(a))[0];
        if (!pick) { starters.push({ slot, slotName: SLOT_NAMES[slot], empty: true }); continue; }
        used.add(pick.id);
        starters.push({ ...pick, slot, slotName: SLOT_NAMES[slot] });
      }
    }
    const backupsUsed = new Set();
    for (const s of starters) {
      if (s.empty || s.playProb >= 1) continue;
      const b = players.filter((x) => !used.has(x.id) && !backupsUsed.has(x.id) && x.eligible.includes(s.slot) && x.playProb > 0 && !x.onIR && canSubIn(s, x))
        .sort((a, c) => c.mu * c.playProb - a.mu * a.playProb)[0];
      let backup = b ? { id: b.id, name: b.name, mu: b.mu, sigma: b.sigma, offense: b.offense, playProb: b.playProb } : null;
      const cb = (CONDITIONAL_BACKUPS[s.name] || {})[wk];
      if (cb) {
        const x = players.find((p) => p.name === cb.name);
        if (!x) throw new Error(`Conditional backup ${cb.name} not on team ${team.id}`);
        const form = W_SEASON * (x.seasonPPG || 0) + W_LAST4 * (x.last4PPG ?? x.seasonPPG ?? 0);
        const mu = cb.mu ?? form * (x.mult || 1);
        const cand = { id: x.id, name: x.name, mu, sigma: Math.max(x.sigma, MIN_CV * mu), offense: true, playProb: cb.playProb, conditional: true };
        console.log(`  Conditional backup for ${s.name} wk${wk}: ${x.name} mu ${round1(mu)} (season ${x.seasonPPG}, last4 ${x.last4PPG}, mult ${x.mult}) vs default ${backup ? backup.name + ' ' + round1(backup.mu * backup.playProb) : 'none'}`);
        if (!used.has(x.id) && !backupsUsed.has(x.id) && (!backup || mu * cb.playProb > backup.mu * backup.playProb)) backup = cand;
      }
      if (backup) { backupsUsed.add(backup.id); s.backup = backup; }
    }
    const h = history[team.id];
    const off = starters.filter((s) => !s.empty && s.offense);
    const def = starters.filter((s) => !s.empty && !s.offense);
    const expected = (s) => s.mu * s.playProb + (s.backup ? s.backup.mu * s.backup.playProb * (1 - s.playProb) : 0);
    const defProj = def.reduce((a, s) => a + s.espn, 0);
    const defOpenShare = defProj > 0 ? def.filter((s) => !s.locked).reduce((a, s) => a + s.espn, 0) / defProj : 1;
    return {
      week: wk,
      starters,
      offenseMu: off.reduce((a, s) => a + expected(s), 0),
      defenseMu: def.reduce((a, s) => a + expected(s), 0),
      defenseSigma: sd(h.defMisses) * Math.sqrt(Math.max(0, defOpenShare)),
      defenseSigmaFull: sd(h.defMisses),
      lockedCount: starters.filter((s) => s.locked).length,
      bench: players.filter((x) => !used.has(x.id)),
    };
  }

  const lineups = {};
  for (const id of TEAMS) lineups[id] = Object.fromEntries([...ROUND1, ...ROUND2].map((wk) => [wk, buildLineup(teams[id], wk)]));

  // ---------- Monte Carlo ----------
  const rand = mulberry32(SEED);
  const z = normalSampler(rand);
  // One simulated week. Who plays is drawn first (injury risk); then each player who plays gets
  // performance noise, rescaled (k) so noise plus injury risk together match the team's target spread.
  const playsDraw = (prob) => prob >= 1 || rand() < prob;
  function drawWeek(lu, k) {
    let base = lu.defenseMu, noise = lu.defenseSigma * z(); // defenders/K/DST/P/HC as one unit
    for (const s of lu.starters) {
      if (s.empty || !s.offense) continue;
      const who = playsDraw(s.playProb) ? s : s.backup && playsDraw(s.backup.playProb) ? s.backup : null;
      if (!who) continue;
      base += who.mu;
      noise += who.sigma * z();
    }
    return base + k * noise;
  }
  // Spread of the performance noise alone, with the projected starters all playing.
  // noiseSD: players still to play; fullNoiseSD: the whole lineup, as if no game had been played yet.
  const noiseSD = (lu) => Math.sqrt(lu.defenseSigma ** 2 + lu.starters.filter((s) => !s.empty && s.offense).reduce((a, s) => a + s.sigma ** 2, 0));
  const fullNoiseSD = (lu) => Math.sqrt(lu.defenseSigmaFull ** 2 + lu.starters.filter((s) => !s.empty && s.offense).reduce((a, s) => a + s.sigmaFull ** 2, 0));
  // Variance from who plays: each offensive slot scores the starter's mean, the backup's, or 0
  const injuryVar = (lu) => lu.starters.filter((s) => !s.empty && s.offense).reduce((a, s) => {
    const pB = s.backup ? (1 - s.playProb) * s.backup.playProb : 0;
    const muB = s.backup ? s.backup.mu : 0;
    const m = s.playProb * s.mu + pB * muB;
    return a + s.playProb * s.mu ** 2 + pB * muB ** 2 - m ** 2;
  }, 0);
  // Each team-week's total spread is matched to a target: halfway between how far that team's
  // actual scores missed ESPN's projections this season and the league-wide figure (a one-season
  // SD is noisy, so it is pulled toward the league). Those misses already include injuries, so the
  // injury variance is taken out of the target before the performance noise is scaled to it.
  const leagueMissSD = sd(leagueMisses);
  const spreadTarget = Object.fromEntries(TEAMS.map((id) => [id, SPREAD_SHRINK * sd(history[id].misses) + (1 - SPREAD_SHRINK) * leagueMissSD]));
  // Carryover: does a team that beats its projection one week tend to beat it the next? Measured as the
  // correlation of back-to-back misses across the league. A negative estimate is treated as none.
  const carry = lagOneCorrelation(Object.values(missByTeam).map((s) => Array.from(s)));
  const carryover = Math.max(0, CARRYOVER_SHRINK * carry.rho);
  const rawSpread = {};
  function simulate(weeks) {
    const out = Object.fromEntries(TEAMS.map((id) => [id, new Float64Array(SIMS)]));
    for (const id of TEAMS) {
      // One shared draw per team per run, felt in every week of the round: it carries a share
      // (carryover) of each week's spread, and the week's own noise is scaled down to make room.
      const shared = Float64Array.from({ length: SIMS }, z);
      for (const wk of weeks) {
        const final = history[id].actual[wk];
        if (final !== undefined) { for (let i = 0; i < SIMS; i++) out[id][i] += final; continue; } // week already played
        const raw = noiseSD(lineups[id][wk]);
        rawSpread[`${id}-${wk}`] = raw;
        // The target covers a whole week; with some games final only the remaining share of it applies
        const openShare = raw > 0 ? (raw / fullNoiseSD(lineups[id][wk])) ** 2 : 0;
        const k = raw > 0 ? Math.sqrt(Math.max(0, spreadTarget[id] ** 2 * openShare * (1 - carryover) - injuryVar(lineups[id][wk]))) / raw : 1;
        const sharedSD = spreadTarget[id] * Math.sqrt(openShare * carryover);
        for (let i = 0; i < SIMS; i++) out[id][i] += drawWeek(lineups[id][wk], k) + sharedSD * shared[i];
      }
    }
    return out;
  }
  const pBeat = (a, b) => {
    let w = 0;
    for (let i = 0; i < SIMS; i++) w += a[i] > b[i] ? 1 : a[i] === b[i] ? 0.5 : 0;
    return w / SIMS;
  };
  const pct = (arr, q) => { const s = Array.from(arr).sort((a, b) => a - b); return s[Math.floor(q * (s.length - 1))]; };

  console.log(`Simulating ${SIMS} runs (seed ${SEED})...`);
  const r1 = simulate(ROUND1);
  const r2 = simulate(ROUND2);

  const allVals = TEAMS.flatMap((id) => Array.from(r1[id]));
  const BIN = 10;
  let min = Infinity, max = -Infinity; // a loop, not Math.min(...): spreading 4 x SIMS args overflows the stack
  for (const v of allVals) { if (v < min) min = v; if (v > max) max = v; }
  const lo = Math.floor(min / BIN) * BIN;
  const hi = Math.ceil(max / BIN) * BIN;
  const binEdges = [];
  for (let x = lo; x < hi; x += BIN) binEdges.push(x);
  const histogram = (arr) => {
    const c = new Array(binEdges.length).fill(0);
    for (const v of arr) c[Math.min(binEdges.length - 1, Math.floor((v - lo) / BIN))]++;
    return c.map((n) => Math.round((n / SIMS) * 10000) / 100);
  };

  const opponents = OPPONENTS.map((id) => {
    const others = OPPONENTS.filter((x) => x !== id);
    const pA = pBeat(r1[others[0]], r1[others[1]]);
    const r2Win = pA * pBeat(r2[AUSTIN], r2[others[0]]) + (1 - pA) * pBeat(r2[AUSTIN], r2[others[1]]);
    return {
      teamId: id,
      winProb: pBeat(r1[AUSTIN], r1[id]),
      otherSemi: { teamA: others[0], teamB: others[1], pTeamAWins: pA },
      round2WinProbIfAdvance: r2Win,
    };
  }).sort((a, b) => b.winProb - a.winProb);
  opponents.forEach((o) => { o.titleProb = o.winProb * o.round2WinProbIfAdvance; });

  const tiebreakUsed = opponents[0].winProb - opponents[1].winProb < TIEBREAK_GAP;
  const pick = tiebreakUsed ? [...opponents.slice(0, 2)].sort((a, b) => b.titleProb - a.titleProb)[0] : opponents[0];

  // ---------- Key factors ----------
  function keyFactors(id) {
    const t = teams[id];
    const factors = { byes: [], injuries: [], hot: [], bestMatchups: [], worstMatchups: [] };
    for (const wk of ROUND1) {
      const lu = lineups[id][wk];
      for (const p of t.roster) {
        const pw = playerWeek(p, wk);
        const proTeam = proTeams[p.proTeamId];
        if (!pw.onBye || !proTeam || !Object.keys(proTeam.opp).length) continue; // no pro team: unsigned, not on bye
        if (pw.offense && (pw.seasonPPG || 0) >= 8) factors.byes.push(`${p.name} (wk ${wk}, ${pw.seasonPPG} PPG)`);
        if (!pw.offense) {
          // Would he start otherwise? Use his projection in the other round 1 week.
          const other = playerWeek(p, ROUND1.find((w) => w !== wk));
          const starts = lineups[id][ROUND1.find((w) => w !== wk)].starters.some((s) => s.id === p.id);
          if (starts && other.espn >= 4) factors.byes.push(`${p.name} (wk ${wk}, ${SLOT_NAMES[[17, 16, 18, 19].find((sl) => p.eligible.includes(sl))] || 'IDP'})`);
        }
      }
      for (const s of lu.starters.filter((x) => !x.empty && x.offense && x.dvpRank)) {
        const row = { week: wk, name: s.name, opp: s.opp, pos: s.pos, rank: s.dvpRank, mult: s.mult, mu: round1(s.mu) };
        if (s.dvpRank >= 25) factors.bestMatchups.push(row);
        if (s.dvpRank <= 8) factors.worstMatchups.push(row);
      }
    }
    for (const p of t.roster) {
      const pw = playerWeek(p, CURRENT_WEEK);
      if (pw.offense && p.injuryStatus && !['ACTIVE', 'NORMAL'].includes(p.injuryStatus) && (pw.seasonPPG || 0) >= 6) {
        factors.injuries.push(`${p.name}: ${p.injuryStatus.replace('_', ' ').toLowerCase()} (${pw.seasonPPG} PPG)`);
      }
      if (pw.offense && pw.last4PPG !== null && pw.seasonPPG !== null && pw.last4PPG - pw.seasonPPG >= 3 && pw.last4PPG >= 10) {
        factors.hot.push({ name: p.name, last4PPG: pw.last4PPG, seasonPPG: pw.seasonPPG });
      }
    }
    factors.hot.sort((a, b) => (b.last4PPG - b.seasonPPG) - (a.last4PPG - a.seasonPPG));
    factors.bestMatchups.sort((a, b) => b.rank - a.rank);
    factors.worstMatchups.sort((a, b) => a.rank - b.rank);
    return factors;
  }

  const slimLineup = (lu) => ({
    week: lu.week,
    offense: round1(lu.offenseMu),
    defense: round1(lu.defenseMu),
    total: round1(lu.offenseMu + lu.defenseMu),
    starters: lu.starters.filter((s) => !s.empty).map((s) => ({
      slot: s.slotName, name: s.name, pos: s.pos, proTeam: s.proTeam, opp: s.opp, status: s.status,
      playProb: s.playProb, espn: s.espn, expected: round1(s.mu * s.playProb + (s.backup ? s.backup.mu * s.backup.playProb * (1 - s.playProb) : 0)),
      dvpRank: s.dvpRank, mult: s.mult, seasonPPG: s.seasonPPG, last4PPG: s.last4PPG, backup: s.backup ? s.backup.name : null,
    })),
    emptySlots: lu.starters.filter((s) => s.empty).map((s) => s.slotName),
  });

  // Assumptions are built from the settings above so the published list can't drift from the model
  const pctText = (x) => `${Math.round(x * 100)}%`;
  const finalWeeks = ROUND1.filter((wk) => wk < CURRENT_WEEK);
  const setWeeks = ROUND1.filter((wk) => wk >= CURRENT_WEEK && SET_LINEUP_WEEKS.includes(wk));
  const bestWeeks = ROUND1.filter((wk) => wk >= CURRENT_WEEK && !SET_LINEUP_WEEKS.includes(wk));
  const swaps = Object.entries(LINEUP_SWAPS).flatMap(([id, list]) => list.map((sw) => `${sw.in} in for ${sw.out} on ${teams[id].owner}'s team`));
  const overrides = Object.entries(PLAY_PROB_OVERRIDES).flatMap(([name, byWeek]) => Object.entries(byWeek).map(([wk, prob]) => `${name} ${pctText(prob)} (wk ${wk})`));
  const conditionals = Object.entries(CONDITIONAL_BACKUPS).flatMap(([name, byWeek]) => Object.entries(byWeek).map(([wk, cb]) =>
    `if ${name} sits in week ${wk}, ${cb.name} fills in (${pctText(cb.playProb)} to play${cb.mu != null ? `, ${cb.mu} points expected` : ''}) when that beats the bench backup`));
  const lineupText = [
    finalWeeks.length && `Week ${finalWeeks.join(', ')} is final: actual scores.`,
    setWeeks.length && `Week ${setWeeks.join(', ')} uses each team's actual ESPN lineup${swaps.length ? ` (expected changes: ${swaps.join('; ')})` : ''}.`,
    bestWeeks.length && `Week ${bestWeeks.join(', ')} uses each team's best projected lineup from its current roster.`,
  ].filter(Boolean).join(' ');
  const lockedStarters = TEAMS.reduce((a, id) => a + (lineups[id][CURRENT_WEEK] ? lineups[id][CURRENT_WEEK].lockedCount : 0), 0);
  if (inProgress.size) console.warn(`\nWARNING: week ${CURRENT_WEEK} games in progress for ${[...inProgress].join(', ')}: treated as not yet played. Rerun when they are final.`);

  const output = {
    generatedAt: new Date(NOW).toISOString(),
    season: SEASON,
    round: { name: 'Round 1', weeks: ROUND1 },
    tiebreakWeeks: ROUND2,
    weekCarryover: { measured: Math.round(carry.rho * 1000) / 1000, used: Math.round(carryover * 1000) / 1000, pairs: carry.pairs },
    sims: SIMS,
    seed: SEED,
    assumptions: [
      `Objective: maximize the chance Austin wins round 1 (weeks ${ROUND1.join(' + ')} combined).`,
      `Weeks ${ROUND2.join('-')} are only a tiebreaker, used if the top two win chances are within ${TIEBREAK_GAP * 100} percentage points.`,
      lineupText,
      lockedStarters > 0 && `Week ${CURRENT_WEEK} is under way: ${lockedStarters} starters whose games are finished count at their actual scores, and each team's spread covers only the players still to play.`,
      inProgress.size > 0 && `Games in progress when this ran are treated as not yet played (${[...inProgress].join(', ')}).`,
      `Offense: ${pctText(W_ESPN)} ESPN projection, ${pctText(1 - W_ESPN)} recent form (${pctText(W_SEASON)} season PPG, ${pctText(W_LAST4)} last-4 PPG) times a matchup multiplier. Players with fewer than 2 games: ESPN projection only.`,
      `Matchup multiplier: fantasy points the opposing defense allowed to that position in weeks 1-${CURRENT_WEEK - 1}, pulled ${MATCHUP_SHRINK === 0.5 ? 'halfway' : pctText(MATCHUP_SHRINK)} toward league average.`,
      'Defenders, K, D/ST, P and HC: ESPN projection only, with the spread of the team\'s misses against ESPN\'s projections on those slots.',
      `Byes score 0. Week ${CURRENT_WEEK}: OUT/IR = 0, doubtful plays ${pctText(PLAY_PROB.DOUBTFUL)} of the time, questionable ${pctText(PLAY_PROB.QUESTIONABLE)}. Later weeks: injured players are 90% once ESPN's expected return date has passed, 0 before it; out-for-season = 0.`,
      overrides.length && `Manual chance-of-playing overrides from practice reports: ${overrides.join(', ')}.`,
      conditionals.length && `Planned fill-ins: ${conditionals.join('; ')}.`,
      'A starter who sits is replaced by the best bench backup for his slot, who may himself be questionable. The backup\'s game must not have kicked off by the time the starter is ruled out (game-time decisions: 90 minutes before the starter\'s kickoff). Players on fantasy IR are not used as backups.',
      'Each team\'s total spread (performance noise plus injury risk) is matched to how far its actual scores missed ESPN\'s projections this season, pulled halfway toward the league-wide figure.',
      `Week-to-week carryover: across the league this season, a team's misses against its projection in back-to-back weeks had a correlation of ${carry.rho.toFixed(2)} (${carry.pairs} pairs). ${carryover > 0 ? `The model uses ${carryover.toFixed(2)} (pulled ${CARRYOVER_SHRINK === 0.5 ? 'halfway' : pctText(CARRYOVER_SHRINK)} toward zero), so a team running hot or cold in one week of a round tends to stay that way in the other.` : 'That is no sign of carryover, so the weeks of a round are drawn independently.'}`,
      `No adjustment for teams beating or missing their projections on average: over ${HISTORY_WEEKS.length} weeks that difference is within normal noise.`,
    ].filter(Boolean),
    dvpRankNote: 'Defense rank 1 = allows the fewest fantasy points to the position, 32 = allows the most.',
    recommendation: {
      teamId: pick.teamId,
      owner: teams[pick.teamId].owner,
      winProb: pick.winProb,
      tiebreakUsed,
    },
    opponents: opponents.map((o) => ({
      ...o,
      owner: teams[o.teamId].owner,
      otherSemi: { ...o.otherSemi, teamAOwner: teams[o.otherSemi.teamA].owner, teamBOwner: teams[o.otherSemi.teamB].owner },
    })),
    distribution: { binWidth: BIN, binStarts: binEdges },
    teams: TEAMS.map((id) => ({
      teamId: id,
      owner: teams[id].owner,
      name: teams[id].name,
      seed: teams[id].seed,
      record: teams[id].record,
      pointsFor: teams[id].pointsFor,
      weeklyScores: history[id].scores,
      seasonMissAvg: round1(mean(history[id].misses)),
      projectionMissSD: round1(sd(history[id].misses)),
      spreadTarget: round1(spreadTarget[id]),
      modelSpreadByWeek: Object.fromEntries(Object.entries(rawSpread).filter(([key]) => key.startsWith(`${id}-`)).map(([key, v]) => [key.split('-')[1], round1(v)])),
      defenseSpread: round1(sd(history[id].defMisses)),
      round1: {
        mean: round1(mean(Array.from(r1[id]))),
        p10: round1(pct(r1[id], 0.1)), p25: round1(pct(r1[id], 0.25)), p50: round1(pct(r1[id], 0.5)),
        p75: round1(pct(r1[id], 0.75)), p90: round1(pct(r1[id], 0.9)),
        histogram: histogram(r1[id]),
      },
      round2Mean: round1(mean(Array.from(r2[id]))),
      lineups: ROUND1.map((wk) => slimLineup(lineups[id][wk])),
      keyFactors: keyFactors(id),
    })),
  };

  const outPath = process.env.FORECAST_OUT || path.join(__dirname, '..', 'public', 'fantasy-playoff-forecast-2026.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));

  console.log('\nRound 1 (weeks 14+15)');
  for (const t of output.teams) console.log(`  ${t.owner.padEnd(16)} mean ${t.round1.mean}  p10-p90 ${t.round1.p10}-${t.round1.p90}`);
  console.log(`League projection-miss SD per team-week: ${round1(leagueMissSD)}`);
  console.log(`Week-to-week carryover of misses: measured ${carry.rho.toFixed(3)} over ${carry.pairs} pairs -> used ${carryover.toFixed(3)}`);
  for (const t of output.teams) console.log(`  ${t.owner.padEnd(16)} own miss SD ${t.projectionMissSD} -> target ${t.spreadTarget} (model raw by week ${JSON.stringify(t.modelSpreadByWeek)})`);
  for (const t of output.teams) if (t.keyFactors.byes.length) console.log(`  ${t.owner.padEnd(16)} byes: ${t.keyFactors.byes.join('; ')}`);
  console.log('Austin win chance by opponent:');
  for (const o of output.opponents) console.log(`  vs ${o.owner.padEnd(16)} ${(o.winProb * 100).toFixed(1)}%   title path ${(o.titleProb * 100).toFixed(1)}%`);
  console.log(`Pick: ${output.recommendation.owner}${tiebreakUsed ? ' (tiebreaker used)' : ''}`);
  console.log(`Wrote ${outPath}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
