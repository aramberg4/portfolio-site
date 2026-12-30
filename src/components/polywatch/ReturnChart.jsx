import React from 'react';
import {
  Chart as ChartJS, LinearScale, CategoryScale, LineController, LineElement,
  PointElement, Tooltip, Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { useEquitySeries, useRealEquity } from '../../hooks/usePolywatch';
import { ALGO_COLORS, FALLBACK_COLOR, REAL_COLOR, REAL_START, fmtPct } from './format';

ChartJS.register(LinearScale, CategoryScale, LineController, LineElement, PointElement, Tooltip, Legend);

/** Last equity at or before `ts`; null when the series starts later. */
const equityAt = (series, ts) => {
  let last = null;
  for (const s of series) {
    if (s.ts > ts) break;
    last = s.equity;
  }
  return last;
};

/** Paper and real as % return since the real wallet's first day, so their moves compare directly. */
const ReturnChart = ({ algo }) => {
  const nowTs = Math.floor(Date.now() / 1000);
  // One extra day so the paper snapshot just before the start is in range.
  const days = Math.ceil((nowTs - REAL_START) / 86400) + 1;
  const { series } = useEquitySeries([algo.id], days);
  const real = useRealEquity(days);

  const paper = series[algo.id] || [];
  const realSeries = real?.series || [];
  const paperBase = equityAt(paper, REAL_START) ?? paper[0]?.equity;
  const realBase = realSeries[0]?.equity;
  const ready = paperBase > 0 && realBase > 0;

  // The paper curve's timestamps, from the start to a live "now" point.
  const allTs = [REAL_START, ...paper.map((s) => s.ts).filter((ts) => ts > REAL_START && ts < nowTs), nowTs];
  const labels = allTs.map((ts) =>
    new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  );
  const returns = (points, base, current) => allTs.map((ts) =>
    (ts === nowTs ? current : equityAt(points, ts) ?? base) / base - 1,
  );

  const line = (label, data, color) => ({
    label,
    data,
    borderColor: color.border,
    backgroundColor: color.bg,
    borderWidth: 2,
    pointRadius: 0,
    pointHitRadius: 8,
    tension: 0.2,
  });
  const datasets = ready ? [
    line(algo.name, returns(paper, paperBase, algo.equity), ALGO_COLORS[algo.id] || FALLBACK_COLOR),
    line('Real Top 10 Mirror', returns(realSeries, realBase, real.equity), REAL_COLOR),
  ] : [];

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { labels: { color: '#D1D5DB', boxWidth: 12 } },
      tooltip: {
        callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtPct(ctx.parsed.y)}` },
      },
    },
    scales: {
      x: { ticks: { color: '#6B7280', maxTicksLimit: 8 }, grid: { color: '#1F2937' } },
      y: {
        ticks: { color: '#6B7280', callback: (v) => `${Math.round(v * 100)}%` },
        grid: { color: '#1F2937' },
      },
    },
  };

  return (
    <div className="rounded-xl bg-gray-800 border border-gray-700 p-4 min-w-0">
      <h2 className="font-semibold text-white mb-3">Return since December 20</h2>
      <div className="relative h-72 lg:h-[420px]">
        {ready
          ? <Line data={{ labels, datasets }} options={options} />
          : <div className="h-full flex items-center justify-center text-gray-600">Loading…</div>}
      </div>
      <p className="mt-3 text-xs text-gray-400">
        Both start at 0% on December 20, 2026, the day the real wallet began trading.
      </p>
    </div>
  );
};

export default ReturnChart;
