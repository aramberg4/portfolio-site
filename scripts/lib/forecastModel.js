// Pure pieces of the playoff forecast model (scripts/forecastPlayoffs2026.js), kept here so they can be tested.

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

const BACK_FROM_INJURY_PROB = 0.9;

/**
 * Chance a player plays in week `wk`. `status` is his injury status for `currentWeek`;
 * `statusProb` maps a status to a chance of playing (anything not listed plays).
 * `returnDate` and `gameDate` are ms timestamps; `override` is a manual chance, if any.
 */
function playProbability({ status, statusProb, wk, currentWeek, espn, offense, onIR, returnDate, gameDate, outForSeason, override, onBye }) {
  let p = status in statusProb ? statusProb[status] : 1;
  if (wk > currentWeek) {
    // Later weeks: injured players are 90% once back, per ESPN's return date.
    // A 0 projection means out for offense; for HC/K/D/ST/IDP it can be a real projection.
    if (espn <= 0 && (offense || p < 1)) p = 0;
    else if (p < 1) p = returnDate || p > 0 ? BACK_FROM_INJURY_PROB : 0; // OUT/IR with no return date stays out
  }
  if (onIR && espn <= 0) p = 0;
  if (returnDate && gameDate && returnDate > gameDate) p = 0; // not back yet
  if (outForSeason) p = 0;
  if (override !== undefined) p = override;
  if (onBye) p = 0;
  return p;
}

/**
 * Projected points for an offensive player if he plays: ESPN's projection blended with form x matchup.
 * `games` are his scores in finished weeks, oldest first. `espnIsForecast` is false when ESPN's 0 only
 * reflects an injury listing that a manual override contradicts: the blend then uses form alone.
 */
function offenseMean({ espn, games, mult, wSeason, wLast4, wEspn, espnIsForecast = true }) {
  if (games.length < 2) return espn; // too few games for form; ESPN's projection already accounts for the matchup
  const form = (wSeason * mean(games) + wLast4 * mean(games.slice(-4))) * mult;
  return espnIsForecast ? wEspn * espn + (1 - wEspn) * form : form;
}

/**
 * Correlation between a value and the next one in the same series, pooled over several series
 * (one per team, in week order; a missing week is undefined and breaks the pair).
 * Values are centred on the mean of all series together, so a team that is steadily above or
 * below the rest counts as carryover too.
 */
function lagOneCorrelation(seriesList) {
  const all = seriesList.flat().filter((x) => x !== undefined);
  const m = mean(all);
  const variance = mean(all.map((x) => (x - m) ** 2));
  let sum = 0, pairs = 0;
  for (const s of seriesList) {
    for (let i = 0; i + 1 < s.length; i++) {
      if (s[i] === undefined || s[i + 1] === undefined) continue;
      sum += (s[i] - m) * (s[i + 1] - m);
      pairs++;
    }
  }
  return { rho: pairs && variance > 0 ? sum / pairs / variance : 0, pairs };
}

/** Names used in the manual settings that match nobody on the forecast teams. */
const unknownNames = (names, rosterNames) => [...new Set(names)].filter((n) => !rosterNames.has(n));

module.exports = { mean, sd, round1, mulberry32, normalSampler, playProbability, offenseMean, unknownNames, lagOneCorrelation, BACK_FROM_INJURY_PROB };
