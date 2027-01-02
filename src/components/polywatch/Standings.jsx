import React from 'react';
import { fmtPct, pnlClass } from './format';

const fmtDay = (ts) => new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * Each line's % gain or loss over the chart's selected range, best first. A line that
 * started partway through the range is measured from its start, so every row shows its date.
 * rows: [{ name, color, points: [{ ts, equity }], equity, change? }], where equity is the live value
 * and change, when given, replaces the gain worked out from the points.
 */
const Standings = ({ rows, rangeLabel }) => {
  const ranked = rows
    .filter(({ points, equity }) => points[0]?.equity > 0 && typeof equity === 'number')
    .map((row) => ({ ...row, since: row.points[0].ts, change: row.change ?? row.equity / row.points[0].equity - 1 }))
    .sort((a, b) => b.change - a.change);

  return (
    <div className="rounded-xl bg-gray-800 border border-gray-700 overflow-hidden self-start min-w-0">
      <h2 className="px-4 py-3 border-b border-gray-700 font-semibold text-white">
        Gain / loss <span className="ml-1 text-xs font-normal text-gray-400">{rangeLabel}</span>
      </h2>
      <ol>
        {ranked.map(({ name, color, since, change }, i) => (
          <li
            key={name}
            className="grid grid-cols-[1.25rem_4px_1fr_auto] items-center gap-2.5 px-3 py-2 border-b border-gray-700/50 last:border-b-0"
          >
            <span className="font-mono text-sm text-gray-400 text-right">{i + 1}</span>
            <span className="h-7 rounded-xs" style={{ backgroundColor: color.bg }} />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-white truncate">{name}</span>
              <span className="block text-xs text-gray-400">since {fmtDay(since)}</span>
            </span>
            <span className={`font-mono text-sm ${pnlClass(change)}`}>{fmtPct(change)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};

export default Standings;
