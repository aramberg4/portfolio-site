import React, { useState } from 'react';
import { fmtPct, fmtSignedUsd, pnlClass } from './format';
import { displayName, profileUrl } from './traderLinks';

const TOP_ROWS = 10;

const COLUMNS = [
  { key: 'name', label: 'Trader', value: (t) => displayName(t).toLowerCase() },
  { key: 'pnl', label: 'Paper PnL', value: (t) => t.pnl },
  { key: 'returnPct', label: 'Paper return', value: (t) => t.returnPct },
  { key: 'winRate', label: 'Win rate', value: (t) => t.winRate },
  { key: 'positions', label: 'Positions', value: (t) => t.positions },
  { key: 'realPct', label: 'Real return', value: (t) => t.realPct },
];

/** Sorted copy; traders with no value for the column stay last in either direction. */
const sortTraders = (traders, { key, desc }) => {
  const { value } = COLUMNS.find((c) => c.key === key);
  return [...traders].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (x == null || y == null) return (x == null) - (y == null);
    const order = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return desc ? -order : order;
  });
};

const TraderPnl = ({ algo, traders, realTraders, loading }) => {
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState({ key: 'pnl', desc: true });
  if (!algo || traders.length === 0) {
    return <p className="mb-8 text-gray-400">{loading ? 'Loading…' : 'Trader PnL is unavailable right now.'}</p>;
  }

  const seated = new Set((algo.config?.roster ?? []).map((r) => r.wallet));
  const real = new Map(realTraders.map((t) => [t.wallet, t]));
  const profitable = traders.filter((t) => t.pnl > 0).length;
  const sorted = sortTraders(traders.map((t) => ({ ...t, realPct: real.get(t.wallet)?.pnlPct })), sort);
  const rows = showAll ? sorted : sorted.slice(0, TOP_ROWS);

  // A new column starts highest first, or A–Z for names; clicking it again flips it.
  const sortBy = (key) => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }));

  return (
    <section aria-labelledby="trader-pnl-heading" className="mb-8 rounded-xl bg-gray-800 border border-gray-700 p-5 sm:p-6">
      <h2 id="trader-pnl-heading" className="text-2xl font-bold text-white">All-Time PnL by Trader</h2>
      <p className="mt-1 text-sm text-gray-400 max-w-3xl">
        What copying each trader has made or lost since July 28, former members included. This is
        our PnL, not theirs. {profitable} of {traders.length} traders are profitable. Dollar
        amounts are the paper version; the real column is after fees.
      </p>

      <div className="mt-4 overflow-x-auto">
        <table id="trader-pnl-table" className="w-full text-sm tabular-nums">
          <thead>
            <tr className="border-b border-gray-700 text-xs text-gray-400">
              {COLUMNS.map(({ key, label }) => {
                const active = sort.key === key;
                const align = key === 'name' ? 'text-left' : 'text-right';
                return (
                  <th
                    key={key}
                    scope="col"
                    aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                    className={`pr-4 last:pr-0 font-medium ${align}`}
                  >
                    <button
                      type="button"
                      onClick={() => sortBy(key)}
                      className={`cursor-pointer whitespace-nowrap py-2 hover:text-white ${active ? 'text-white' : ''}`}
                    >
                      {label}
                      <span aria-hidden="true" className={`ml-1 ${active ? '' : 'text-gray-600'}`}>
                        {active ? (sort.desc ? '▼' : '▲') : '↕'}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-700/60 text-gray-300">
            {rows.map((t) => {
              const { realPct } = t;
              return (
                <tr key={t.wallet}>
                  <th scope="row" className="py-2 pr-4 text-left font-normal whitespace-nowrap">
                    <a
                      href={profileUrl(t)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-blue-400 underline underline-offset-4 decoration-blue-400/40 hover:text-blue-300 hover:decoration-blue-300"
                    >
                      {displayName(t)}
                    </a>
                    {!seated.has(t.wallet) && (
                      <span className="ml-2 rounded-md bg-gray-700 px-1.5 py-0.5 text-xs text-gray-300">Former</span>
                    )}
                  </th>
                  <td className={`py-2 pr-4 text-right font-semibold ${pnlClass(t.pnl)}`}>{fmtSignedUsd(t.pnl)}</td>
                  <td className={`py-2 pr-4 text-right ${pnlClass(t.returnPct)}`}>{fmtPct(t.returnPct)}</td>
                  <td className="py-2 pr-4 text-right">{t.winRate == null ? '—' : `${Math.round(t.winRate * 100)}%`}</td>
                  <td className="py-2 pr-4 text-right">{t.positions}</td>
                  <td className={`py-2 text-right ${realPct == null ? 'text-gray-500' : pnlClass(realPct)}`}>
                    {realPct == null ? '—' : fmtPct(realPct / 100)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {traders.length > TOP_ROWS && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          aria-expanded={showAll}
          aria-controls="trader-pnl-table"
          className="mt-4 text-sm font-medium text-blue-400 underline underline-offset-4 hover:text-blue-300"
        >
          {showAll ? `Show first ${TOP_ROWS} only` : `Show all ${traders.length} traders`}
        </button>
      )}
    </section>
  );
};

export default TraderPnl;
