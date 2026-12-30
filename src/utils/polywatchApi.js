const API_BASE = import.meta.env.VITE_POLYWATCH_API || 'https://api.austinramberg.com';

async function get(path) {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) throw new Error(`polywatch API ${res.status} on ${path}`);
  return res.json();
}

// The paper books trade a $10,000 bankroll; the site shows them as if they had
// started with $100, so they sit on the same scale as the real wallet. Only
// amounts and share counts scale, never prices or percentages.
const PAPER_SCALE = 1 / 100;
const PAPER_AMOUNTS = [
  'startingCash', 'cash', 'equity', 'positionsValue', 'realizedPnl', 'unrealizedPnl',
  'openExposure', 'costBasis', 'shares', 'usdc', 'pnl', 'staked',
  'bestTrade', 'worstTrade',
];

const scalePaper = (row) => {
  const scaled = { ...row };
  for (const key of PAPER_AMOUNTS) {
    if (typeof row[key] === 'number') scaled[key] = row[key] * PAPER_SCALE;
  }
  return scaled;
};

const getPaper = async (path) => (await get(path)).map(scalePaper);

export const fetchAlgos = () => getPaper('/api/algos');
export const fetchEquity = (id, days = 30) => getPaper(`/api/algos/${id}/equity?days=${days}`);
export const fetchPositions = (id, status = 'open') => getPaper(`/api/algos/${id}/positions?status=${status}`);
export const fetchFills = (id, limit = 100) => getPaper(`/api/algos/${id}/fills?limit=${limit}`);

export const fetchTraders = (id) => getPaper(`/api/algos/${id}/traders`);

// The real wallet: actual dollars, not scaled.
export const fetchRealEquity = (days = 30) => get(`/api/live/equity?days=${days}`);
// Each bet paper made since the real wallet went live, and whether real missed it.
export const fetchCoverage = () => get('/api/live/coverage');
// Per trader, the real wallet is percentages only.
export const fetchRealTraders = () => get('/api/live/traders?mode=live');
