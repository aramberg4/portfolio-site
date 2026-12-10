const test = require('node:test');
const assert = require('node:assert/strict');
const { mean, sd, mulberry32, normalSampler, playProbability, offenseMean, unknownNames, lagOneCorrelation } = require('./forecastModel');

const STATUS = { QUESTIONABLE: 0.7, DOUBTFUL: 0.25, OUT: 0, INJURY_RESERVE: 0, SUSPENSION: 0 };
const play = (over) => playProbability({
  status: 'ACTIVE', statusProb: STATUS, wk: 14, currentWeek: 14, espn: 12, offense: true, onIR: false,
  returnDate: null, gameDate: 2000, outForSeason: false, override: undefined, onBye: false, ...over,
});

test('current week uses the injury status', () => {
  assert.equal(play({}), 1);
  assert.equal(play({ status: 'QUESTIONABLE' }), 0.7);
  assert.equal(play({ status: 'DOUBTFUL' }), 0.25);
  assert.equal(play({ status: 'OUT' }), 0);
  assert.equal(play({ status: 'SOMETHING_NEW' }), 1);
});

test('later weeks: injured players are 90% once back, out with no return date stays out', () => {
  assert.equal(play({ wk: 15, status: 'QUESTIONABLE' }), 0.9);
  assert.equal(play({ wk: 15, status: 'OUT' }), 0);
  assert.equal(play({ wk: 15, status: 'OUT', returnDate: 1000 }), 0.9);
  assert.equal(play({ wk: 15, status: 'OUT', returnDate: 3000 }), 0); // back after this week's game
});

test('later weeks: a 0 projection means out for offense, not for a healthy HC/K/DST/IDP', () => {
  assert.equal(play({ wk: 15, espn: 0 }), 0);
  assert.equal(play({ wk: 15, espn: 0, offense: false }), 1);
  assert.equal(play({ wk: 15, espn: 0, offense: false, status: 'QUESTIONABLE' }), 0);
  assert.equal(play({ wk: 15, espn: -1, offense: false }), 1); // D/ST can project negative
});

test('fantasy IR with no projection, out for season, and byes are 0', () => {
  assert.equal(play({ onIR: true, espn: 0 }), 0);
  assert.equal(play({ onIR: true, espn: 8 }), 1);
  assert.equal(play({ outForSeason: true }), 0);
  assert.equal(play({ onBye: true }), 0);
});

test('a manual override beats everything except a bye', () => {
  assert.equal(play({ status: 'INJURY_RESERVE', onIR: true, espn: 0, outForSeason: true, override: 0.2 }), 0.2);
  assert.equal(play({ status: 'QUESTIONABLE', override: 1 }), 1);
  assert.equal(play({ override: 0 }), 0);
  assert.equal(play({ override: 0.8, onBye: true }), 0);
});

const W = { wSeason: 0.6, wLast4: 0.4, wEspn: 0.5 };

test('offense mean blends ESPN with form x matchup', () => {
  const games = [10, 10, 10, 10, 20, 20, 20, 20]; // season 15, last four 20 -> form 17
  assert.equal(offenseMean({ espn: 13, games, mult: 1, ...W }), 15);
  assert.ok(Math.abs(offenseMean({ espn: 13, games, mult: 1.1, ...W }) - (6.5 + 0.5 * 17 * 1.1)) < 1e-9);
});

test('offense mean falls back to ESPN alone with fewer than 2 games', () => {
  assert.equal(offenseMean({ espn: 9, games: [30], mult: 1.2, ...W }), 9);
  assert.equal(offenseMean({ espn: 9, games: [], mult: 1.2, ...W }), 9);
});

test('offense mean ignores an ESPN 0 that a manual override contradicts', () => {
  const games = [14, 16];
  assert.equal(offenseMean({ espn: 0, games, mult: 1, ...W }), 7.5); // 0 taken as a real projection
  assert.equal(offenseMean({ espn: 0, games, mult: 1, ...W, espnIsForecast: false }), 15);
});

test('unknownNames lists setting names missing from the rosters, once each', () => {
  const roster = new Set(['Jahmyr Gibbs', 'Tee Higgins']);
  assert.deepEqual(unknownNames(['Jahmyr Gibbs', 'Te Higgins', 'Te Higgins'], roster), ['Te Higgins']);
  assert.deepEqual(unknownNames(['Tee Higgins'], roster), []);
});

test('lag-one correlation: steady teams carry over, alternating ones reverse, noise is near zero', () => {
  assert.equal(lagOneCorrelation([[10, 10, 10, 10], [-10, -10, -10, -10]]).rho, 1);
  assert.equal(lagOneCorrelation([[1, -1, 1, -1], [-1, 1, -1, 1]]).rho, -1);
  assert.deepEqual(lagOneCorrelation([[5, undefined, 5], [-5, -5, undefined]]), { rho: 1, pairs: 1 });
  assert.deepEqual(lagOneCorrelation([[], [3]]), { rho: 0, pairs: 0 });
  const z = normalSampler(mulberry32(7));
  const noise = Array.from({ length: 200 }, () => Array.from({ length: 13 }, z));
  assert.ok(Math.abs(lagOneCorrelation(noise).rho) < 0.05);
});

test('mean and sd', () => {
  assert.equal(mean([]), 0);
  assert.equal(mean([1, 2, 3]), 2);
  assert.equal(sd([5]), 0);
  assert.equal(sd([2, 4, 4, 4, 5, 5, 7, 9]), Math.sqrt(32 / 7));
});

test('seeded random numbers repeat, and the normal sampler is standard normal', () => {
  const a = mulberry32(2026), b = mulberry32(2026);
  for (let i = 0; i < 5; i++) assert.equal(a(), b());
  const z = normalSampler(mulberry32(1));
  const draws = Array.from({ length: 50000 }, z);
  assert.ok(Math.abs(mean(draws)) < 0.02);
  assert.ok(Math.abs(sd(draws) - 1) < 0.02);
});
