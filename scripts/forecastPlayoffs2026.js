#!/usr/bin/env node

/**
 * 2026 playoff round 1 forecast (weeks 14 + 15) for ESPN league 26867.
 *
 * Austin (1 seed) picks his round 1 opponent from seeds 2-4. This script pulls
 * live ESPN data, builds each team's best projected lineup for weeks 14-17,
 * Monte Carlo simulates the two-week totals and writes
 * public/fantasy-playoff-forecast-2026.json for the Analytics tab.
 *
 * Usage: ESPN_S2=... ESPN_SWID={...} node scripts/forecastPlayoffs2026.js [seed]
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const LEAGUE_ID = 26867;
const SEASON = 2026;
const HOST = 'lm-api-reads.fantasy.espn.com';
// Cookies from env vars, or from a gitignored .env at the repo root (ESPN_S2=..., ESPN_SWID={...})
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* no .env: env vars only */ }
const ESPN_S2 = process.env.ESPN_S2;
const SWID = process.env.ESPN_SWID;

const AUSTIN = 10;
const OPPONENTS = [2, 6, 3]; // Alec (seed 2), Aidan (seed 3), Michael Eaton (seed 4)
const TEAMS = [AUSTIN, ...OPPONENTS];
const HISTORY_WEEKS = Array.from({ length: 13 }, (_, i) => i + 1);
const ROUND1 = [14, 15];
const ROUND2 = [16, 17];
const ALL_WEEKS = Array.from({ length: 17 }, (_, i) => i + 1);

const SIMS = 20000;
const SEED = Number(process.argv[2]) || 2026;
const TIEBREAK_GAP = 0.03;

// Model knobs (agreed in the planning session)
const W_SEASON = 0.6;
const W_LAST4 = 0.4;
const W_ESPN = 0.5; // offense: half ESPN projection, half form x matchup
const MATCHUP_SHRINK = 0.5; // pull defense-vs-position multiplier halfway to 1.0
const SPREAD_SHRINK = 0.5; // team spread target: halfway between its own and the league's projection-miss SD
const MIN_CV = 0.4; // offensive player SD floor as a share of his mean
const PLAY_PROB = { QUESTIONABLE: 0.7, DOUBTFUL: 0.25, OUT: 0, INJURY_RESERVE: 0, SUSPENSION: 0 };
// Manual chance-of-playing overrides from practice reports, by player name and week.
// e.g. { 'Matthew Stafford': { 14: 0.95, 15: 0.95 } } after a full practice.
const PLAY_PROB_OVERRIDES = {
  'Davante Adams': { 15: 0.2 }, // McVay: IR practice window not opened in week 14 (AP, Dec 7)
  'Jahmyr Gibbs': { 14: 0.45 }, // low ankle sprain, DNP Wed walkthrough, "improving", day-to-day (Dec 9)
  'Tee Higgins': { 14: 0.6 }, // hamstring, limited Wed after missing week 13 (Dec 9)
  'Matthew Stafford': { 14: 1 }, // full practice Wed (Dec 9)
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

if (!ESPN_S2 || !SWID) {
  console.error('Set ESPN_S2 and ESPN_SWID env vars (league cookies).');
  process.exit(1);
}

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

// ---------- Stats helpers ----------

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const sd = (a) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};
const round1 = (x) => Math.round(x * 10) / 10;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalSampler(rand) {
  return () => {
    let u = 0;
    while (u === 0) u = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
}

// ---------- Main ----------

async function main() {
  console.log('Fetching league, rosters and pro schedules...');
  const league = await get(leaguePath('view=mRoster&view=mTeam&view=mSettings&scoringPeriodId=14'));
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

  // ESPN injury details: expected return date and out-for-season flag (kona_playercard view)
  const cards = await get(leaguePath('view=kona_playercard&scoringPeriodId=14'), { players: { filterIds: { value: rosterIds } } });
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
    if (wk <= 13) {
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
  const history = Object.fromEntries(TEAMS.map((id) => [id, { scores: [], misses: [], defActual: [] }]));
  const leagueMisses = []; // actual minus ESPN-projected starters total, every team-week in the league
  for (const wk of HISTORY_WEEKS) {
    process.stdout.write(`  box scores week ${wk}\r`);
    const box = await get(leaguePath(`view=mMatchupScore&view=mBoxscore&scoringPeriodId=${wk}`));
    for (const m of box.schedule.filter((x) => x.matchupPeriodId === wk)) {
      for (const side of [m.home, m.away]) {
        if (!side) continue;
        const h = history[side.teamId];
        const entries = (side.rosterForCurrentScoringPeriod || { entries: [] }).entries.filter((e) => e.lineupSlotId !== 20 && e.lineupSlotId !== 21);
        let actual = 0, projected = 0, def = 0;
        for (const e of entries) {
          const p = e.playerPoolEntry.player;
          const a = e.playerPoolEntry.appliedStatTotal || 0;
          const pr = (p.stats || []).find((s) => s.statSourceId === 1 && s.scoringPeriodId === wk);
          actual += a;
          projected += pr ? pr.appliedTotal : 0;
          if (!OFFENSE_POS[p.defaultPositionId]) def += a;
        }
        leagueMisses.push(actual - projected);
        if (!h) continue;
        h.scores[wk - 1] = round1(side.totalPoints);
        h.misses.push(actual - projected);
        h.defActual.push(def);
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
      if (wk > 13) continue;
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
  function playerWeek(p, wk) {
    const w = weekly[p.id] || { actual: {}, proj: {} };
    const pro = proTeams[p.proTeamId];
    const onBye = !pro || pro.bye === wk || !pro.opp[wk];
    const espn = w.proj[wk] || 0;
    const status = p.injuryStatus;
    let playProb = status in PLAY_PROB ? PLAY_PROB[status] : 1;
    if (wk > 14) {
      // Status is for week 14. Later weeks: injured players are 90% once back, per ESPN's return date
      // A 0 projection means out for offense; for HC/K/D/ST/IDP it can be a real projection (Panthers HC, wk 15)
      if (espn <= 0 && (OFFENSE_POS[p.posId] || playProb < 1)) playProb = 0;
      else if (playProb < 1) playProb = p.returnDate || playProb > 0 ? 0.9 : 0; // OUT/IR with no return date stays out
    }
    if (p.onIR && espn <= 0) playProb = 0;
    // Not back yet: ESPN's expected return date is after this week's game
    const gameDate = pro && pro.gameDate[wk];
    if (p.returnDate && gameDate && p.returnDate > gameDate) playProb = 0;
    if (p.outForSeason) playProb = 0;
    const override = (PLAY_PROB_OVERRIDES[p.name] || {})[wk];
    if (override !== undefined) playProb = override;
    if (onBye) playProb = 0;

    // Games played, weeks 1-13. ESPN logs a 0.0 for weeks a rostered player was ruled out
    // (e.g. Kenneth Walker, weeks 10-12); a 0 with a 0 projection is a missed game, not a dud.
    const games = Object.entries(w.actual)
      .filter(([k, v]) => Number(k) <= 13 && !(v === 0 && !(w.proj[k] > 0)))
      .sort((a, b) => Number(a[0]) - Number(b[0])).map(([, v]) => v);
    const pos = OFFENSE_POS[p.posId];
    const oppId = pro && pro.opp[wk];
    let mu, sigma, matchup = null, seasonPPG = null, last4PPG = null;

    if (pos) {
      seasonPPG = mean(games);
      last4PPG = mean(games.slice(-4));
      matchup = oppId && dvp[pos][oppId] ? dvp[pos][oppId] : { rank: null, mult: 1, avg: null };
      if (games.length >= 2) {
        const form = W_SEASON * seasonPPG + W_LAST4 * last4PPG;
        mu = W_ESPN * espn + (1 - W_ESPN) * form * matchup.mult;
      } else {
        mu = espn * matchup.mult;
      }
      sigma = Math.max(sd(games), MIN_CV * mu);
    } else {
      mu = espn; // light treatment: ESPN projection only; variance handled at team level
      sigma = 0;
    }
    return {
      id: p.id, name: p.name, pos: pos || 'IDP/K/DST', offense: !!pos, proTeam: abbrev(p.proTeamId),
      opp: onBye ? 'BYE' : abbrev(oppId), onBye, status, playProb,
      espn: round1(espn), mu: Math.max(0, mu), sigma,
      seasonPPG: seasonPPG === null ? null : round1(seasonPPG),
      last4PPG: last4PPG === null ? null : round1(last4PPG),
      dvpRank: matchup && !onBye ? matchup.rank : null,
      mult: matchup && !onBye ? Math.round(matchup.mult * 100) / 100 : null,
      eligible: p.eligible,
    };
  }

  // Best lineup on expected value; each starter gets the best unused bench backup for his slot
  function buildLineup(team, wk) {
    const players = team.roster.map((p) => playerWeek(p, wk));
    const ev = (x) => x.mu * x.playProb;
    const used = new Set();
    const starters = [];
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
      const b = players.filter((x) => !used.has(x.id) && !backupsUsed.has(x.id) && x.eligible.includes(s.slot) && x.playProb > 0)
        .sort((a, c) => c.mu * c.playProb - a.mu * a.playProb)[0];
      let backup = b ? { id: b.id, name: b.name, mu: b.mu, sigma: b.sigma, offense: b.offense, playProb: b.playProb } : null;
      const cb = (CONDITIONAL_BACKUPS[s.name] || {})[wk];
      if (cb) {
        const x = players.find((p) => p.name === cb.name);
        if (!x) throw new Error(`Conditional backup ${cb.name} not on team ${team.id}`);
        const form = 0.6 * (x.seasonPPG || 0) + 0.4 * (x.last4PPG ?? x.seasonPPG ?? 0);
        const mu = cb.mu ?? form * (x.mult || 1);
        const cand = { id: x.id, name: x.name, mu, sigma: Math.max(x.sigma, MIN_CV * mu), offense: true, playProb: cb.playProb, conditional: true };
        console.log(`  Conditional backup for ${s.name} wk${wk}: ${x.name} mu ${round1(mu)} (season ${x.seasonPPG}, last4 ${x.last4PPG}, mult ${x.mult}) vs default ${backup ? backup.name + ' ' + round1(backup.mu * backup.playProb) : 'none'}`);
        if (!used.has(x.id) && (!backup || mu * cb.playProb > backup.mu * backup.playProb)) backup = cand;
      }
      if (backup) { backupsUsed.add(backup.id); s.backup = backup; }
    }
    const h = history[team.id];
    const off = starters.filter((s) => !s.empty && s.offense);
    const def = starters.filter((s) => !s.empty && !s.offense);
    const expected = (s) => s.mu * s.playProb + (s.backup ? s.backup.mu * s.backup.playProb * (1 - s.playProb) : 0);
    return {
      week: wk,
      starters,
      offenseMu: off.reduce((a, s) => a + expected(s), 0),
      defenseMu: def.reduce((a, s) => a + expected(s), 0),
      defenseSigma: sd(h.defActual),
      bench: players.filter((x) => !used.has(x.id)),
    };
  }

  const lineups = {};
  for (const id of TEAMS) lineups[id] = Object.fromEntries([...ROUND1, ...ROUND2].map((wk) => [wk, buildLineup(teams[id], wk)]));

  // ---------- Monte Carlo ----------
  const rand = mulberry32(SEED);
  const z = normalSampler(rand);
  // One simulated week. Who plays is drawn first (injury risk); then each player who plays gets
  // performance noise. Only the noise is rescaled to the team's target spread (k), so injury
  // risk still widens the range on top of it.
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
  // Spread of the performance noise alone, with the projected starters all playing
  const noiseSD = (lu) => Math.sqrt(lu.defenseSigma ** 2 + lu.starters.filter((s) => !s.empty && s.offense).reduce((a, s) => a + s.sigma ** 2, 0));
  // Each team-week's performance noise is rescaled to a target:
  // halfway between how far that team's actual scores missed ESPN's projections this season
  // and the league-wide figure. A 13-week SD is noisy, so it is pulled toward the league.
  const leagueMissSD = sd(leagueMisses);
  const spreadTarget = Object.fromEntries(TEAMS.map((id) => [id, SPREAD_SHRINK * sd(history[id].misses) + (1 - SPREAD_SHRINK) * leagueMissSD]));
  const rawSpread = {};
  function simulate(weeks) {
    const out = Object.fromEntries(TEAMS.map((id) => [id, new Float64Array(SIMS)]));
    for (const id of TEAMS) {
      for (const wk of weeks) {
        const raw = noiseSD(lineups[id][wk]);
        rawSpread[`${id}-${wk}`] = raw;
        const k = raw > 0 ? spreadTarget[id] / raw : 1;
        for (let i = 0; i < SIMS; i++) out[id][i] += drawWeek(lineups[id][wk], k);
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
  const lo = Math.floor(Math.min(...allVals) / BIN) * BIN;
  const hi = Math.ceil(Math.max(...allVals) / BIN) * BIN;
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
        if (!pw.onBye) continue;
        if (pw.offense && (pw.seasonPPG || 0) >= 8) factors.byes.push(`${p.name} (wk ${wk}, ${pw.seasonPPG} PPG)`);
        if (!pw.offense) {
          // Would he start otherwise? Use his projection in the other round 1 week.
          const other = playerWeek(p, ROUND1.find((w) => w !== wk));
          const starts = lineups[id][ROUND1.find((w) => w !== wk)].starters.some((s) => s.id === p.id);
          if (starts && other.espn >= 4) factors.byes.push(`${p.name} (wk ${wk}, ${p.posId === 5 ? 'K' : p.posId === 16 ? 'D/ST' : 'IDP'})`);
        }
      }
      for (const s of lu.starters.filter((x) => !x.empty && x.offense && x.dvpRank)) {
        const row = { week: wk, name: s.name, opp: s.opp, pos: s.pos, rank: s.dvpRank, mult: s.mult, mu: round1(s.mu) };
        if (s.dvpRank >= 25) factors.bestMatchups.push(row);
        if (s.dvpRank <= 8) factors.worstMatchups.push(row);
      }
    }
    for (const p of t.roster) {
      const pw = playerWeek(p, 14);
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

  const output = {
    generatedAt: new Date().toISOString(),
    season: SEASON,
    round: { name: 'Round 1', weeks: ROUND1 },
    sims: SIMS,
    seed: SEED,
    assumptions: [
      'Objective: maximize the chance Austin wins round 1 (weeks 14 + 15 combined).',
      'Weeks 16-17 are only a tiebreaker, used if the top two win chances are within 3 points.',
      'Week 14 uses each team\'s actual ESPN lineup (Pat Bryant swapped in for Makai Lemon on Aidan\'s team). Week 15 uses each team\'s best projected lineup from its current roster.',
      'Offense: half ESPN projection, half recent form (60% season PPG, 40% last-4 PPG) times a matchup multiplier.',
      'Matchup multiplier: fantasy points the opposing defense allowed to that position in weeks 1-13, pulled halfway toward league average.',
      'Defenders, K, D/ST, P and HC: ESPN projection only, with the team\'s season spread on those slots.',
      'Byes score 0. Week 14: OUT/IR = 0, doubtful plays 25% of the time, questionable 70%. Later weeks: injured players are 90% once ESPN\'s expected return date has passed, 0 before it; out-for-season = 0.',
      'A starter who sits is replaced by the best bench backup for his slot, who may himself be questionable.',
      'Each team\'s performance noise is scaled to how far its actual scores missed ESPN\'s projections this season, pulled halfway toward the league-wide figure. Injury risk widens the range on top of that.',
      'No adjustment for teams beating or missing their projections on average: over 13 weeks that difference is within normal noise.',
    ],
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
      modelSpreadWk14: round1(rawSpread[`${id}-14`]),
      defenseSpread: round1(sd(history[id].defActual)),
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

  const outPath = path.join(__dirname, '..', 'public', 'fantasy-playoff-forecast-2026.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));

  console.log('\nRound 1 (weeks 14+15)');
  for (const t of output.teams) console.log(`  ${t.owner.padEnd(16)} mean ${t.round1.mean}  p10-p90 ${t.round1.p10}-${t.round1.p90}`);
  console.log(`League projection-miss SD per team-week: ${round1(leagueMissSD)}`);
  for (const t of output.teams) console.log(`  ${t.owner.padEnd(16)} own miss SD ${t.projectionMissSD} -> target ${t.spreadTarget} (model raw wk14 ${t.modelSpreadWk14})`);
  for (const t of output.teams) if (t.keyFactors.byes.length) console.log(`  ${t.owner.padEnd(16)} byes: ${t.keyFactors.byes.join('; ')}`);
  console.log('Austin win chance by opponent:');
  for (const o of output.opponents) console.log(`  vs ${o.owner.padEnd(16)} ${(o.winProb * 100).toFixed(1)}%   title path ${(o.titleProb * 100).toFixed(1)}%`);
  console.log(`Pick: ${output.recommendation.owner}${tiebreakUsed ? ' (tiebreaker used)' : ''}`);
  console.log(`Wrote ${outPath}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
