export const fmtUsdCents = (n) =>
  `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const fmtSignedUsd = (n) =>
  `${n >= 0 ? '+' : ''}${fmtUsdCents(n)}`;

export const fmtPct = (n) =>
  `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(1)}%`;

export const pnlClass = (n) => (n >= 0 ? 'text-emerald-400' : 'text-red-400');

export const fmtPrice = (p) => `${Math.round(p * 100)}¢`;

// v1 go-live (Jul 16 2026 UTC) — drives the "Day N" counter.
export const EXPERIMENT_START = Date.UTC(2026, 6, 16) / 1000;

// v2 scoped reset (classified-tier ingestion): new T0 for Insider Echo /
// Sharp Follow, regime seam for everyone else — drawn on the equity chart.
export const EXPERIMENT_V2 = Date.UTC(2026, 6, 22, 0, 37, 37) / 1000;

// v3 (Aug 17 2026): day-33 risk overhaul — per-event exposure caps, Insider
// Echo/Sharp Follow exit stacks + 30d time-stop, Inverse Losers favorite-fade
// guard. Existing >30d positions bulk-exit on the first poll after deploy,
// so curves show a seam here — drawn on the equity chart.
export const EXPERIMENT_V3 = Date.UTC(2026, 7, 17, 23, 14, 56) / 1000;

// The bot began trading the real Polymarket US wallet — drawn on the equity chart.
export const REAL_START = Date.UTC(2026, 11, 20, 19, 48, 29) / 1000;

export const ALGO_COLORS = {
  'top-10-mirror': { bg: '#0891B2', border: '#0E7490' },
  'top-50-consensus': { bg: '#A78BFA', border: '#A78BFA' },
  'top-100-consensus': { bg: '#F472B6', border: '#F472B6' },
  'hand-picked-mirror': { bg: '#34D399', border: '#34D399' },
};

export const REAL_COLOR = { bg: '#F59E0B', border: '#F59E0B' };

export const MISSED_COLOR = { bg: 'rgba(239, 68, 68, 0.45)', border: '#EF4444' };

// For any algo without its own color above.
export const FALLBACK_COLOR = { bg: '#9CA3AF', border: '#6B7280' };
