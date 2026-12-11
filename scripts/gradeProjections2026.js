#!/usr/bin/env node

/**
 * Grades ESPN's 2026 projections at the player level (weeks 1-13, league 26867) and backtests the
 * playoff forecast's offensive blend (scripts/forecastPlayoffs2026.js) against ESPN alone.
 * Measurement only: it reads ESPN and prints tables; it does not touch the forecast or its JSON.
 *
 * Usage: node scripts/gradeProjections2026.js
 * Optional env: GRADE_CACHE_DIR (raw ESPN responses are cached there so reruns make no requests),
 *               GRADE_OUT (write the results as JSON to this path).
 */

const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ESPN_S2, SWID } = require('./lib/espnAuth');
const { mean, sd, mulberry32 } = require('./lib/forecastModel');

const FORECAST_JSON = path.join(__dirname, '..', 'public', 'fantasy-playoff-forecast-2026.json');

const LEAGUE_ID = 26867;
const SEASON = 2026;
const HOST = 'lm-api-reads.fantasy.espn.com';
const WEEKS = Array.from({ length: 13 }, (_, i) => i + 1);
const BACKTEST_WEEKS = WEEKS.filter((wk) => wk >= 5);
const CACHE_DIR = process.env.GRADE_CACHE_DIR || path.join(os.tmpdir(), 'espn-grade-2026');

// The forecast model's knobs, copied from scripts/forecastPlayoffs2026.js
const W_SEASON = 0.6;
const W_LAST4 = 0.4;
const W_ESPN = 0.75;
const MATCHUP_SHRINK = 0.5;
const MIN_CV = 0.4;
const OFFENSE_POS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE' };
const SLOT_GROUP = { 16: 'D/ST', 17: 'K', 18: 'P', 19: 'HC', 8: 'IDP', 9: 'IDP', 10: 'IDP', 11: 'IDP', 12: 'IDP', 13: 'IDP', 14: 'IDP', 15: 'IDP' };
const ESPN_WEIGHTS = [0, 0.25, 0.5, 0.75, 1];

// ---------- HTTP (cached) ----------

function get(apiPath, filter) {
  const key = crypto.createHash('sha1').update(apiPath + JSON.stringify(filter || null)).digest('hex');
  const file = path.join(CACHE_DIR, `${key}.json`);
  if (fs.existsSync(file)) return Promise.resolve(JSON.parse(fs.readFileSync(file, 'utf8')));
  return new Promise((resolve, reject) => {
    const headers = { Accept: 'application/json', Cookie: `espn_s2=${ESPN_S2}; SWID=${SWID}` };
    if (filter) headers['X-Fantasy-Filter'] = JSON.stringify(filter);
    const req = https.request({ hostname: HOST, path: apiPath, method: 'GET', headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${apiPath}`));
        try {
          const json = JSON.parse(data);
          fs.writeFileSync(file, data);
          resolve(json);
        } catch (e) { reject(new Error(`Bad JSON for ${apiPath}: ${e.message}`)); }
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => { req.destroy(); reject(new Error(`Timeout ${apiPath}`)); });
    req.end();
  });
}

const leaguePath = (q) => `/apis/v3/games/ffl/seasons/${SEASON}/segments/0/leagues/${LEAGUE_ID}?${q}`;

// ---------- Stats helpers ----------

const r2 = (x) => Math.round(x * 100) / 100;
const rmse = (a) => Math.sqrt(mean(a.map((x) => x * x)));
const mae = (a) => mean(a.map(Math.abs));
const errStats = (errs) => ({ n: errs.length, bias: r2(mean(errs)), mae: r2(mae(errs)), rmse: r2(rmse(errs)), sd: r2(sd(errs)) });

function table(title, rows) {
  console.log(`\n${title}`);
  if (!rows.length) return console.log('  (no rows)');
  const cols = Object.keys(rows[0]);
  const width = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c]).length)));
  console.log('  ' + cols.map((c, i) => c.padEnd(width[i])).join('  '));
  for (const r of rows) console.log('  ' + cols.map((c, i) => String(r[c]).padEnd(width[i])).join('  '));
}

// ---------- Main ----------

async function main() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const league = await get(leaguePath('view=mSettings'));
  const pro = await get(`/apis/v3/games/ffl/seasons/${SEASON}?view=proTeamSchedules_wl`);

  const opp = {}; // proTeamId -> { wk: opponent proTeamId }
  for (const t of pro.settings.proTeams) {
    opp[t.id] = {};
    for (const [wk, games] of Object.entries(t.proGamesByScoringPeriod || {})) {
      const g = games[0];
      opp[t.id][Number(wk)] = g.homeProTeamId === t.id ? g.awayProTeamId : g.homeProTeamId;
    }
  }
  const periodOf = {};
  for (const [period, wks] of Object.entries(league.settings.scheduleSettings.matchupPeriods || {})) {
    for (const wk of wks) periodOf[wk] = Number(period);
  }

  // Weekly actual and projected points per player, as the forecast script builds them
  const weekly = {};
  const record = (p, wk) => {
    const w = (weekly[p.id] = weekly[p.id] || { posId: p.defaultPositionId, proTeamId: p.proTeamId, actual: {}, proj: {}, actualTeam: {} });
    for (const s of p.stats || []) {
      if (s.scoringPeriodId !== wk || s.seasonId !== SEASON || s.statSplitTypeId !== 1) continue;
      if (s.statSourceId === 0) { w.actual[wk] = s.appliedTotal; if (s.proTeamId) w.actualTeam[wk] = s.proTeamId; }
      if (s.statSourceId === 1) w.proj[wk] = s.appliedTotal;
    }
  };

  const rows = []; // one per starter per team-week
  const matchups = []; // head-to-head pairings, one per matchup per week
  for (const wk of WEEKS) {
    process.stderr.write(`  week ${wk}\r`);
    const pool = await get(leaguePath(`view=kona_player_info&scoringPeriodId=${wk}`), {
      players: { filterSlotIds: { value: [0, 2, 4, 6] }, filterStatsForSplitTypeIds: { value: [1] }, limit: 1200, sortPercOwned: { sortPriority: 1, sortAsc: false } },
    });
    pool.players.forEach((pl) => record(pl.player, wk));
    const box = await get(leaguePath(`view=mMatchupScore&view=mBoxscore&scoringPeriodId=${wk}`));
    for (const m of box.schedule.filter((x) => x.matchupPeriodId === (periodOf[wk] || wk))) {
      if (m.home && m.away) matchups.push({ wk, a: m.home.teamId, b: m.away.teamId });
      for (const side of [m.home, m.away]) {
        if (!side) continue;
        for (const e of (side.rosterForCurrentScoringPeriod || { entries: [] }).entries) {
          const p = e.playerPoolEntry.player;
          record(p, wk); // also covers rostered players outside the top-1200 pool
          if (e.lineupSlotId === 20 || e.lineupSlotId === 21) continue;
          const pr = (p.stats || []).find((s) => s.statSourceId === 1 && s.scoringPeriodId === wk && s.seasonId === SEASON && s.statSplitTypeId === 1);
          rows.push({
            wk, teamId: side.teamId, id: p.id, name: p.fullName, posId: p.defaultPositionId, slot: e.lineupSlotId,
            group: OFFENSE_POS[p.defaultPositionId] || SLOT_GROUP[e.lineupSlotId] || `slot ${e.lineupSlotId}`,
            offense: !!OFFENSE_POS[p.defaultPositionId],
            proj: pr ? pr.appliedTotal : 0, hasProj: !!pr, actual: e.playerPoolEntry.appliedStatTotal || 0,
          });
        }
      }
    }
  }
  process.stderr.write('\n');
  for (const r of rows) r.miss = r.actual - r.proj;
  const out = { weeks: WEEKS, starterRows: rows.length };

  // ---------- Check 4 first: does the player data reproduce the team-level figure? ----------
  const teamWeeks = {};
  for (const r of rows) (teamWeeks[`${r.wk}-${r.teamId}`] = teamWeeks[`${r.wk}-${r.teamId}`] || []).push(r);
  const tw = Object.values(teamWeeks);
  const teamMiss = tw.map((rs) => rs.reduce((a, r) => a + r.miss, 0));
  const variance = (a) => sd(a) ** 2;
  // Sum of player-level variances: each starter's miss measured from his group's average miss
  const groupBias = {};
  for (const g of new Set(rows.map((r) => r.group))) groupBias[g] = mean(rows.filter((r) => r.group === g).map((r) => r.miss));
  const sumSq = (rs) => rs.reduce((a, r) => a + (r.miss - groupBias[r.group]) ** 2, 0);
  const comove = (pick) => {
    const totals = tw.map((rs) => rs.filter(pick).reduce((a, r) => a + r.miss, 0));
    const teamVar = variance(totals);
    const playerVar = mean(tw.map((rs) => sumSq(rs.filter(pick))));
    const n = mean(tw.map((rs) => rs.filter(pick).length));
    return {
      teamWeeks: tw.length, startersPerTeam: r2(n), teamMissSD: r2(Math.sqrt(teamVar)), sdIfIndependent: r2(Math.sqrt(playerVar)),
      varianceRatio: r2(teamVar / playerVar), impliedPairCorr: r2((teamVar / playerVar - 1) / (n - 1)),
    };
  };
  out.check4 = {
    teamMissMean: r2(mean(teamMiss)), teamMissSD: r2(sd(teamMiss)),
    all: comove(() => true), offense: comove((r) => r.offense), nonOffense: comove((r) => !r.offense),
  };
  table('CHECK 4 - team-week miss rebuilt from players (handoff figure: SD 29.2)', [
    { scope: 'all starters', meanMiss: out.check4.teamMissMean, ...out.check4.all },
    { scope: 'offense only', meanMiss: '', ...out.check4.offense },
    { scope: 'IDP/K/DST/HC only', meanMiss: '', ...out.check4.nonOffense },
  ]);

  // ---------- Check 1: ESPN accuracy per player by position ----------
  const ruledOut = rows.filter((r) => r.proj === 0 && r.actual === 0);
  const graded = rows.filter((r) => !(r.proj === 0 && r.actual === 0));
  const groups = ['QB', 'RB', 'WR', 'TE', 'K', 'D/ST', 'HC', 'IDP', ...new Set(graded.map((r) => r.group))].filter((g, i, a) => a.indexOf(g) === i);
  const check1 = [];
  for (const g of [...groups, 'ALL']) {
    const rs = graded.filter((r) => g === 'ALL' || r.group === g);
    if (!rs.length) continue;
    const projected = rs.filter((r) => r.proj > 0);
    const zeros = projected.filter((r) => r.actual === 0).length;
    check1.push({
      pos: g, ...errStats(rs.map((r) => r.miss)), avgProj: r2(mean(rs.map((r) => r.proj))), avgActual: r2(mean(rs.map((r) => r.actual))),
      projOver0: projected.length, scoredExactly0: zeros, zeroRate: `${r2((100 * zeros) / (projected.length || 1))}%`,
      proj0ButScored: rs.filter((r) => r.proj === 0).length,
    });
  }
  out.check1 = { excludedRuledOut: ruledOut.length, noProjectionRecord: rows.filter((r) => !r.hasProj).length, byPosition: check1 };
  table(`CHECK 1 - ESPN accuracy per starter, weeks 1-13 (miss = actual - projection; ${ruledOut.length} rows with projection 0 and score 0 excluded)`, check1);
  table('  position ids seen per group (to confirm the grouping)', Object.entries(rows.reduce((a, r) => {
    a[r.group] = a[r.group] || new Set(); a[r.group].add(r.posId); return a;
  }, {})).map(([g, s]) => ({ group: g, defaultPositionIds: [...s].sort((a, b) => a - b).join(',') })));

  // ---------- Check 2: spread by projection bucket, offense ----------
  const buckets = [[0.01, 5], [5, 10], [10, 15], [15, 20], [20, 99]];
  const offGraded = graded.filter((r) => r.offense && r.proj > 0);
  const spread = (rs) => buckets.map(([lo, hi]) => {
    const b = rs.filter((r) => r.proj >= lo && r.proj < hi);
    const played = b.filter((r) => r.actual !== 0);
    const avg = mean(b.map((r) => r.proj));
    return {
      projection: hi === 99 ? `${lo}+` : `${lo < 1 ? 0 : lo}-${hi}`, n: b.length, avgProj: r2(avg), missSD: r2(sd(b.map((r) => r.miss))),
      sdShareOfProj: r2(sd(b.map((r) => r.miss)) / avg), nScoredOver0: played.length,
      sdShareScoredOver0: r2(sd(played.map((r) => r.miss)) / mean(played.map((r) => r.proj))),
    };
  });
  out.check2 = { buckets: spread(offGraded), byPosition: {} };
  table(`CHECK 2 - offensive miss SD as a share of ESPN's projection (model floor MIN_CV = ${MIN_CV})`, out.check2.buckets);
  for (const pos of Object.values(OFFENSE_POS)) {
    const rs = offGraded.filter((r) => r.group === pos);
    out.check2.byPosition[pos] = { n: rs.length, sdShareOfProj: r2(sd(rs.map((r) => r.miss)) / mean(rs.map((r) => r.proj))) };
  }
  table('  same, by position (all projections above 0)', Object.entries(out.check2.byPosition).map(([pos, v]) => ({ pos, ...v })));

  // ---------- Check 3: blend vs ESPN, weeks 5-13, built only from earlier weeks ----------
  const dvpCache = {};
  function dvpAsOf(wk) {
    if (dvpCache[wk]) return dvpCache[wk];
    const allowed = {};
    for (const w of Object.values(weekly)) {
      const pos = OFFENSE_POS[w.posId];
      if (!pos) continue;
      for (const [k, pts] of Object.entries(w.actual)) {
        const past = Number(k);
        if (past >= wk) continue;
        const def = (opp[w.actualTeam[past] || w.proTeamId] || {})[past];
        if (!def) continue;
        allowed[def] = allowed[def] || {};
        allowed[def][pos] = allowed[def][pos] || {};
        allowed[def][pos][past] = (allowed[def][pos][past] || 0) + pts;
      }
    }
    const dvp = {};
    for (const pos of Object.values(OFFENSE_POS)) {
      const avgs = Object.keys(allowed).filter((id) => Number(id) > 0 && allowed[id][pos]).map((id) => [id, mean(Object.values(allowed[id][pos]))]);
      const leagueAvg = mean(avgs.map(([, a]) => a));
      dvp[pos] = Object.fromEntries(avgs.map(([id, a]) => [id, 1 + MATCHUP_SHRINK * (a / leagueAvg - 1)]));
    }
    return (dvpCache[wk] = dvp);
  }

  const bt = [];
  let espnZero = 0;
  for (const r of rows) {
    if (!r.offense || !BACKTEST_WEEKS.includes(r.wk)) continue;
    if (r.proj <= 0) { espnZero++; continue; } // the model treats an ESPN 0 as out, so there is no mean to grade
    const w = weekly[r.id] || { actual: {}, proj: {}, actualTeam: {} };
    const games = Object.entries(w.actual)
      .filter(([k, v]) => Number(k) < r.wk && !(v === 0 && !(w.proj[k] > 0)))
      .sort((a, b) => Number(a[0]) - Number(b[0])).map(([, v]) => v);
    const oppId = (opp[w.actualTeam[r.wk] || w.proTeamId] || {})[r.wk];
    const mult = (oppId && dvpAsOf(r.wk)[r.group][oppId]) || 1;
    const hasForm = games.length >= 2;
    const form = hasForm ? (W_SEASON * mean(games) + W_LAST4 * mean(games.slice(-4))) * mult : r.proj;
    const mus = Object.fromEntries(ESPN_WEIGHTS.map((wE) => [wE, hasForm ? wE * r.proj + (1 - wE) * form : r.proj]));
    const mu = mus[W_ESPN];
    bt.push({ ...r, hasForm, games: games.length, mus, sigma: Math.max(sd(games), MIN_CV * mu), floorBinds: MIN_CV * mu >= sd(games) });
  }
  const label = (wE) => (wE === 1 ? 'ESPN alone' : wE === 0 ? 'form x matchup alone' : wE === W_ESPN ? `model blend (ESPN ${wE})` : `ESPN weight ${wE}`);
  const btTeams = {};
  for (const r of bt) (btTeams[`${r.wk}-${r.teamId}`] = btTeams[`${r.wk}-${r.teamId}`] || []).push(r);
  const grid = (rs, teams) => ESPN_WEIGHTS.map((wE) => {
    const pe = rs.map((r) => r.actual - r.mus[wE]);
    const te = teams.map((t) => t.reduce((a, r) => a + r.actual - r.mus[wE], 0));
    return {
      method: label(wE), players: pe.length, playerBias: r2(mean(pe)), playerMAE: r2(mae(pe)), playerRMSE: r2(rmse(pe)),
      teamWeeks: te.length, teamBias: r2(mean(te)), teamMAE: r2(mae(te)), teamRMSE: r2(rmse(te)),
    };
  });
  const withForm = bt.filter((r) => r.hasForm);
  // Paired comparison of the model blend against ESPN alone
  const absDiff = bt.map((r) => Math.abs(r.actual - r.mus[W_ESPN]) - Math.abs(r.actual - r.mus[1]));
  const teamAbsDiff = Object.values(btTeams).map((t) => Math.abs(t.reduce((a, r) => a + r.actual - r.mus[W_ESPN], 0)) - Math.abs(t.reduce((a, r) => a + r.actual - r.mus[1], 0)));
  const byWeek = BACKTEST_WEEKS.map((wk) => {
    const rs = bt.filter((r) => r.wk === wk);
    return { wk, players: rs.length, espnRMSE: r2(rmse(rs.map((r) => r.actual - r.mus[1]))), blendRMSE: r2(rmse(rs.map((r) => r.actual - r.mus[W_ESPN]))), formRMSE: r2(rmse(rs.map((r) => r.actual - r.mus[0]))) };
  });
  out.check3 = {
    weeks: BACKTEST_WEEKS, excludedEspnZero: espnZero, usedEspnAlone_under2Games: bt.length - withForm.length,
    all: grid(bt, Object.values(btTeams)),
    playersWithForm: grid(withForm, []).map(({ method, players, playerBias, playerMAE, playerRMSE }) => ({ method, players, playerBias, playerMAE, playerRMSE })),
    byWeek, weeksBlendBeatsEspn: byWeek.filter((w) => w.blendRMSE < w.espnRMSE).length,
    paired: {
      playerAbsErrDiff: r2(mean(absDiff)), playerSE: r2(sd(absDiff) / Math.sqrt(absDiff.length)),
      teamAbsErrDiff: r2(mean(teamAbsDiff)), teamSE: r2(sd(teamAbsDiff) / Math.sqrt(teamAbsDiff.length)),
    },
  };
  table(`CHECK 3 - offensive starters, weeks 5-13, means rebuilt from earlier weeks only (${espnZero} rows with ESPN projection 0 excluded; ${bt.length - withForm.length} rows under 2 games use ESPN alone in every method)`, out.check3.all);
  table('  players with 2+ earlier games only (where the methods actually differ)', out.check3.playersWithForm);
  table(`  RMSE by week (blend beats ESPN alone in ${out.check3.weeksBlendBeatsEspn} of ${BACKTEST_WEEKS.length} weeks)`, byWeek);
  console.log(`  Paired, blend minus ESPN alone, mean absolute error: players ${out.check3.paired.playerAbsErrDiff} (rough SE ${out.check3.paired.playerSE}), team-weeks ${out.check3.paired.teamAbsErrDiff} (rough SE ${out.check3.paired.teamSE}). Negative = blend better.`);

  // Check 2, second half: does the model's own per-player spread match what happened?
  const zs = bt.filter((r) => r.sigma > 0).map((r) => (r.actual - r.mus[W_ESPN]) / r.sigma);
  const sigmaRow = (name, rs) => ({
    players: name, n: rs.length, avgModelSigma: r2(mean(rs.map((r) => r.sigma))), actualRMSE: r2(rmse(rs.map((r) => r.actual - r.mus[W_ESPN]))),
    actualOverModel: r2(rmse(rs.map((r) => r.actual - r.mus[W_ESPN])) / Math.sqrt(mean(rs.map((r) => r.sigma ** 2)))),
  });
  out.check2.modelSigma = {
    rows: [sigmaRow('all', bt), sigmaRow('floor sets the spread', bt.filter((r) => r.floorBinds)), sigmaRow('own-score SD sets the spread', bt.filter((r) => !r.floorBinds))],
    floorBindsShare: r2(bt.filter((r) => r.floorBinds).length / bt.length), zSD: r2(sd(zs)),
  };
  table(`CHECK 2b - the model's per-player spread before team rescaling, weeks 5-13 (floor sets it for ${Math.round(100 * out.check2.modelSigma.floorBindsShare)}% of rows; miss / model spread has SD ${out.check2.modelSigma.zSD}, 1.0 = spot on)`, out.check2.modelSigma.rows);

  // ---------- Check 5: is a projected team-level edge worth its face value? ----------
  // Regress each team-week's actual total on its projected total. Slope 1 = a 10-point projected
  // edge is worth 10 points; slope 0 = projected edges mean nothing. "Within week" compares teams
  // to the league average of the same week, which is what a head-to-head matchup depends on.
  const slopeOf = (xs, ys) => {
    const mx = mean(xs), my = mean(ys);
    const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    const syy = ys.reduce((a, y) => a + (y - my) ** 2, 0);
    const sxy = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0);
    const r = sxy / Math.sqrt(sxx * syy);
    return { slope: r2(sxy / sxx), slopeSE: r2(Math.sqrt((1 - r * r) / (xs.length - 2)) * Math.sqrt(syy / sxx)), corr: r2(r), projSD: r2(Math.sqrt(sxx / (xs.length - 1))) };
  };
  const check5 = [];
  for (const [scope, pick] of [['IDP/K/DST/HC/P', (r) => !r.offense], ['offense', (r) => r.offense], ['all starters', () => true]]) {
    const pts = Object.entries(teamWeeks).map(([key, rs]) => {
      const sel = rs.filter(pick);
      return { wk: Number(key.split('-')[0]), proj: sel.reduce((a, r) => a + r.proj, 0), actual: sel.reduce((a, r) => a + r.actual, 0) };
    });
    const wkMean = (f) => Object.fromEntries(WEEKS.map((wk) => [wk, mean(pts.filter((p) => p.wk === wk).map(f))]));
    const mp = wkMean((p) => p.proj), ma = wkMean((p) => p.actual);
    check5.push({ scope, compare: 'raw', teamWeeks: pts.length, ...slopeOf(pts.map((p) => p.proj), pts.map((p) => p.actual)) });
    check5.push({ scope, compare: 'within week', teamWeeks: pts.length, ...slopeOf(pts.map((p) => p.proj - mp[p.wk]), pts.map((p) => p.actual - ma[p.wk])) });
  }
  out.check5 = check5;
  table('CHECK 5 - actual team-week total regressed on ESPN projected total (slope 1 = a projected edge is worth face value)', check5);

  // ---------- Check 6: do two fantasy teams' misses move together in the same week? ----------
  // The forecast simulates each team on its own. Players in the same NFL game do move together,
  // so two lineups that share games are not independent.
  const groupSD = {};
  for (const g of Object.keys(groupBias)) groupSD[g] = sd(graded.filter((r) => r.group === g).map((r) => r.miss));
  const typeOf = (g) => (['QB', 'RB', 'WR', 'TE'].includes(g) ? 'offense' : g === 'IDP' || g === 'D/ST' ? 'defense' : 'K/HC/P');
  const cellKey = (rel, a, b) => `${rel} | ${[a, b].sort().join(' + ')}`;
  const relation = (ta, tb, wk) => (ta === tb ? 'same NFL team' : (opp[ta] || {})[wk] === tb ? 'opposing NFL teams' : 'different games');
  const cells = {};
  for (const wk of WEEKS) {
    const rs = graded.filter((r) => r.wk === wk).map((r) => {
      const w = weekly[r.id] || { actualTeam: {} };
      return { z: (r.miss - groupBias[r.group]) / groupSD[r.group], team: w.actualTeam[wk] || w.proTeamId, type: typeOf(r.group) };
    }).filter((r) => r.team > 0 && Number.isFinite(r.z));
    for (let i = 0; i < rs.length; i++) {
      for (let j = i + 1; j < rs.length; j++) {
        const c = (cells[cellKey(relation(rs[i].team, rs[j].team, wk), rs[i].type, rs[j].type)] = cells[cellKey(relation(rs[i].team, rs[j].team, wk), rs[i].type, rs[j].type)] || { n: 0, sum: 0, sumSq: 0 });
        const prod = rs[i].z * rs[j].z;
        c.n++; c.sum += prod; c.sumSq += prod * prod;
      }
    }
  }
  const pairCorr = Object.fromEntries(Object.entries(cells).map(([k, c]) => [k, c.sum / c.n]));
  const check6pairs = Object.entries(cells).sort().map(([k, c]) => ({
    pair: k, pairs: c.n, corr: Math.round((c.sum / c.n) * 1000) / 1000,
    roughSE: Math.round(Math.sqrt((c.sumSq / c.n - (c.sum / c.n) ** 2) / c.n) * 1000) / 1000,
  }));
  table('CHECK 6 - correlation between two starters\' misses in the same week, by how their NFL games relate', check6pairs);

  // Same thing measured directly at fantasy-team level
  const missOf = Object.fromEntries(Object.entries(teamWeeks).map(([k, rs]) => [k, rs.reduce((a, r) => a + r.miss, 0)]));
  const mAll = mean(Object.values(missOf));
  const vAll = mean(Object.values(missOf).map((x) => (x - mAll) ** 2));
  const h2h = matchups.filter((m) => WEEKS.includes(m.wk)).map((m) => (missOf[`${m.wk}-${m.a}`] - mAll) * (missOf[`${m.wk}-${m.b}`] - mAll));
  const anyPair = [];
  for (const wk of WEEKS) {
    const ks = Object.keys(missOf).filter((k) => Number(k.split('-')[0]) === wk);
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) anyPair.push((missOf[ks[i]] - mAll) * (missOf[ks[j]] - mAll));
  }
  const teamCorr = [
    { pairing: 'head-to-head opponents', pairs: h2h.length, corr: r2(mean(h2h) / vAll), roughSE: r2(sd(h2h) / vAll / Math.sqrt(h2h.length)) },
    { pairing: 'any two teams, same week', pairs: anyPair.length, corr: r2(mean(anyPair) / vAll), roughSE: r2(sd(anyPair) / vAll / Math.sqrt(anyPair.length)) },
  ];
  table('  fantasy-team level: correlation of two teams\' total misses in the same week', teamCorr);
  out.check6 = { playerPairs: check6pairs, teamLevel: teamCorr };

  // Applied to the round 1 lineups in the published forecast
  if (fs.existsSync(FORECAST_JSON)) {
    const fc = JSON.parse(fs.readFileSync(FORECAST_JSON, 'utf8'));
    const idOf = Object.fromEntries(pro.settings.proTeams.map((t) => [t.abbrev, t.id]));
    const phi = (x) => { // standard normal CDF
      const t = 1 / (1 + 0.2316419 * Math.abs(x));
      const d = 0.3989423 * Math.exp((-x * x) / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
      return x > 0 ? 1 - d : d;
    };
    const starters = (team, wk) => (team.lineups.find((l) => l.week === wk) || { starters: [] }).starters
      .filter((s) => !s.empty && !s.onBye && s.opp !== 'BYE' && idOf[s.proTeam])
      .map((s) => {
        const g = ['QB', 'RB', 'WR', 'TE'].includes(s.pos) ? s.pos : ['K', 'D/ST', 'HC', 'P'].includes(s.slot) ? s.slot : 'IDP';
        return { name: s.name, team: idOf[s.proTeam], type: typeOf(g), sd: groupSD[g] || 0 };
      });
    const me = fc.teams.find((t) => t.teamId === 10);
    const applied = [];
    for (const them of fc.teams.filter((t) => t.teamId !== 10)) {
      let covTotal = 0;
      const perWeek = {};
      for (const wk of me.lineups.map((l) => l.week)) {
        let cov = 0, covShared = 0, shared = 0;
        for (const a of starters(me, wk)) for (const b of starters(them, wk)) {
          const rel = relation(a.team, b.team, wk);
          const c = (pairCorr[cellKey(rel, a.type, b.type)] || 0) * a.sd * b.sd;
          cov += c;
          if (rel !== 'different games') { shared++; covShared += c; }
        }
        perWeek[wk] = { shared, cov, covShared };
        covTotal += cov;
      }
      const d = me.round1.mean - them.round1.mean;
      const weeks = me.lineups.length;
      const indepVar = weeks * (me.spreadTarget ** 2 + them.spreadTarget ** 2);
      applied.push({
        opponent: them.owner,
        ...Object.fromEntries(Object.entries(perWeek).flatMap(([wk, v]) => [[`wk${wk}SharedGamePairs`, v.shared], [`wk${wk}TeamCorr`, r2(v.cov / (me.spreadTarget * them.spreadTarget))], [`wk${wk}FromSharedGames`, r2(v.covShared / (me.spreadTarget * them.spreadTarget))]])),
        meanGap: r2(d), winIfIndependent: `${r2(100 * phi(d / Math.sqrt(indepVar)))}%`, winWithCorrelation: `${r2(100 * phi(d / Math.sqrt(indepVar - 2 * covTotal)))}%`,
      });
    }
    out.check6.applied = applied;
    table('  applied to the round 1 lineups in the forecast file (normal approximation; only the difference between the last two columns matters)', applied);
  }

  // ---------- Check 7: is a team's spread a real trait, or 13 weeks of noise? ----------
  // The forecast gives each team its own spread target: halfway between the SD of its own misses
  // and the league's. If every team really had the same spread, the 10 team SDs would still differ
  // by chance; shuffling the 130 misses between teams shows by how much.
  const teamIds = [...new Set(Object.keys(missOf).map((k) => Number(k.split('-')[1])))].sort((a, b) => a - b);
  const seriesOf = (id, wks) => wks.map((wk) => missOf[`${wk}-${id}`]).filter((x) => x !== undefined);
  const teamSDs = teamIds.map((id) => sd(seriesOf(id, WEEKS)));
  const popVar = (a) => mean(a.map((x) => (x - mean(a)) ** 2));
  const observedVar = popVar(teamSDs);
  const rand = mulberry32(2026);
  const pool = Object.values(missOf);
  const perTeam = Math.floor(pool.length / teamIds.length);
  const SHUFFLES = 20000;
  let atLeast = 0, shuffledVarSum = 0;
  for (let n = 0; n < SHUFFLES; n++) {
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const v = popVar(teamIds.map((_, t) => sd(pool.slice(t * perTeam, (t + 1) * perTeam))));
    shuffledVarSum += v;
    if (v >= observedVar) atLeast++;
  }
  const chanceVar = shuffledVarSum / SHUFFLES;
  const corrOf = (xs, ys) => {
    const mx = mean(xs), my = mean(ys);
    return xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / Math.sqrt(xs.reduce((a, x) => a + (x - mx) ** 2, 0) * ys.reduce((a, y) => a + (y - my) ** 2, 0));
  };
  const half = (pickA, pickB) => r2(corrOf(teamIds.map((id) => sd(seriesOf(id, WEEKS.filter(pickA)))), teamIds.map((id) => sd(seriesOf(id, WEEKS.filter(pickB))))));
  // Does the spread a team has shown so far predict the size of its next miss?
  const priorSD = [], nextAbs = [];
  for (const id of teamIds) for (const wk of WEEKS.filter((w) => w >= 6)) {
    const cur = missOf[`${wk}-${id}`];
    if (cur === undefined) continue;
    priorSD.push(sd(seriesOf(id, WEEKS.filter((w) => w < wk))));
    nextAbs.push(Math.abs(cur - mAll));
  }
  out.check7 = {
    teamSDs: Object.fromEntries(teamIds.map((id, i) => [id, r2(teamSDs[i])])),
    sdOfTeamSDs: r2(Math.sqrt(observedVar)), sdOfTeamSDsIfAllSame: r2(Math.sqrt(chanceVar)),
    shareOfShufflesAtLeastAsUneven: r2(atLeast / SHUFFLES), realShareOfDifferences: r2(Math.max(0, 1 - chanceVar / observedVar)),
    oddVsEvenWeeksCorr: half((w) => w % 2 === 1, (w) => w % 2 === 0), firstVsSecondHalfCorr: half((w) => w <= 6, (w) => w > 6),
    priorSDvsNextAbsMissCorr: r2(corrOf(priorSD, nextAbs)), priorPairs: priorSD.length,
  };
  table('CHECK 7 - SD of each team\'s 13 weekly misses (teams by ESPN id)', [out.check7.teamSDs]);
  table('  are the differences between teams bigger than chance?', [{
    sdOfTeamSDs: out.check7.sdOfTeamSDs, expectedIfAllTeamsSame: out.check7.sdOfTeamSDsIfAllSame,
    shufflesAtLeastAsUneven: `${Math.round(100 * out.check7.shareOfShufflesAtLeastAsUneven)}%`, realShareOfDifferences: out.check7.realShareOfDifferences,
  }]);
  table('  does a team\'s spread persist? (10 teams; 1 = fully, 0 = not at all)', [{
    oddVsEvenWeeks: out.check7.oddVsEvenWeeksCorr, weeks1to6VsWeeks7to13: out.check7.firstVsSecondHalfCorr,
    spreadSoFarVsSizeOfNextMiss: out.check7.priorSDvsNextAbsMissCorr, pairs: out.check7.priorPairs,
  }]);
  if (fs.existsSync(FORECAST_JSON)) {
    const fc = JSON.parse(fs.readFileSync(FORECAST_JSON, 'utf8'));
    const cdf = (x) => {
      const t = 1 / (1 + 0.2316419 * Math.abs(x));
      const d = 0.3989423 * Math.exp((-x * x) / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
      return x > 0 ? 1 - d : d;
    };
    const me = fc.teams.find((t) => t.teamId === 10);
    const leagueSD = sd(Object.values(missOf));
    const win = (them, sA, sB) => `${r2(100 * cdf((me.round1.mean - them.round1.mean) / Math.sqrt(2 * (sA ** 2 + sB ** 2))))}%`;
    out.check7.applied = fc.teams.filter((t) => t.teamId !== 10).map((them) => ({
      opponent: them.owner, ownMissSD: them.projectionMissSD, modelTarget: them.spreadTarget,
      winModelTargets: win(them, me.spreadTarget, them.spreadTarget), winEveryoneLeagueSD: win(them, leagueSD, leagueSD),
      winOwnSDsUnshrunk: win(them, me.projectionMissSD, them.projectionMissSD),
    }));
    table(`  effect on the round 1 win chances (normal approximation; your own miss SD ${me.projectionMissSD}, model target ${me.spreadTarget}, league ${r2(leagueSD)})`, out.check7.applied);
  }

  if (process.env.GRADE_OUT) {
    fs.writeFileSync(process.env.GRADE_OUT, JSON.stringify(out, null, 2));
    console.log(`\nWrote ${process.env.GRADE_OUT}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
