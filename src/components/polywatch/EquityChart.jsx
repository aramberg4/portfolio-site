import React, { useState } from 'react';
import {
  Chart as ChartJS, LinearScale, CategoryScale, LineController, LineElement,
  PointElement, Tooltip, Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { useEquitySeries, useRealEquity } from '../../hooks/usePolywatch';
import { ALGO_COLORS, FALLBACK_COLOR, REAL_COLOR, EXPERIMENT_V2, EXPERIMENT_V3, REAL_START, fmtUsdCents } from './format';
import { HAND_PICKED_BACKTEST } from './handPickedBacktest';
import Standings from './Standings';

ChartJS.register(LinearScale, CategoryScale, LineController, LineElement, PointElement, Tooltip, Legend);

// Dashed amber seams at experiment regime changes — v2 (new T0 for Insider
// Echo / Sharp Follow), v3 (day-33 risk overhaul: event caps, exit stacks,
// favorite-fade guard), and the real wallet's first day. Marks arrive via options.plugins.seams.marks.
const seamsPlugin = {
  id: 'seams',
  afterDraw(chart, _args, opts) {
    for (const { index, label } of opts.marks ?? []) {
      if (index == null || index < 0) continue;
      const x = chart.scales.x.getPixelForValue(index);
      const { top, bottom } = chart.chartArea;
      const { ctx } = chart;
      ctx.save();
      ctx.strokeStyle = '#FBBF24';
      ctx.setLineDash([3, 3]);
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#FBBF24';
      ctx.font = '9px sans-serif';
      const flip = x + 4 + ctx.measureText(label).width > chart.chartArea.right;
      ctx.textAlign = flip ? 'right' : 'left';
      ctx.fillText(label, flip ? x - 4 : x + 4, top + 9);
      ctx.restore();
    }
  },
};

const RANGES = [
  { label: '7d', days: 7, title: 'Last 7 days' },
  { label: '30d', days: 30, title: 'Last 30 days' },
  { label: 'All', days: 365, title: 'All time' },
];

/** The first algo sets the time axis; the other lines are read at its timestamps. */
const EquityChart = ({ algos }) => {
  const [days, setDays] = useState(30);
  const { series, loading } = useEquitySeries(algos.map((a) => a.id), days);
  const real = useRealEquity(days);

  // Snapshots are only written hourly (plus on fills), so append a live "now"
  // point from the 60s-polled summaries — otherwise the curve's right edge can
  // lag live equity by up to an hour while the stats below show the current number.
  const snapTs = [...new Set((series[algos[0].id] || []).map((s) => s.ts))].sort((a, b) => a - b);
  const nowTs = Math.floor(Date.now() / 1000);
  const allTs = snapTs.length > 0 ? [...new Set([...snapTs, nowTs])] : snapTs;
  const labels = allTs.map((ts) =>
    new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  );

  // Reading every line at the same timestamps means adding one doesn't stretch
  // the axis. A line is null before its first snapshot, so it starts there.
  const line = (label, color, points, equityNow) => {
    let i = -1;
    const data = allTs.map((ts) => {
      if (ts === nowTs && typeof equityNow === 'number') return equityNow;
      while (i + 1 < points.length && points[i + 1].ts <= ts) i += 1;
      return i < 0 ? null : points[i].equity;
    });
    return {
      label,
      data,
      borderColor: color.border,
      backgroundColor: color.bg,
      borderWidth: 2,
      pointRadius: 0,
      pointHitRadius: 8,
      tension: 0.2,
    };
  };

  const shows = (id) => algos.some((a) => a.id === id);
  const rows = algos.map((algo) => ({
    name: algo.name,
    color: ALGO_COLORS[algo.id] || FALLBACK_COLOR,
    points: series[algo.id] || [],
    equity: algo.equity,
  }));
  if (real?.series.length > 0) {
    // The dollar line steps up on a deposit; the gain is read from growth, which leaves deposits out.
    const from = real.series[0].growth;
    const change = real.growth > 0 && from > 0 ? real.growth / from - 1 : undefined;
    rows.splice(1, 0, { name: 'Real Top 10 Mirror', color: REAL_COLOR, points: real.series, equity: real.equity, change });
  }
  const datasets = rows.map((r) => line(r.name, r.color, r.points, r.equity));
  // Dashed and ending at launch, so it can't pass for the real paper line, which starts there.
  if (shows('hand-picked-mirror')) {
    const backtest = line('Hand-Picked (backtest)', ALGO_COLORS['hand-picked-mirror'], HAND_PICKED_BACKTEST);
    const launch = allTs.findIndex((ts) => ts >= HAND_PICKED_BACKTEST.at(-1).ts);
    datasets.push({
      ...backtest,
      data: backtest.data.map((v, i) => (launch >= 0 && i > launch ? null : v)),
      borderDash: [6, 4],
    });
  }

  // First snapshot at or after each seam. A seam older than the visible range
  // gets −1 (not drawn) — otherwise findIndex would clamp it to the left edge.
  const seamMarks = [
    { ts: EXPERIMENT_V2, label: 'v2 reset' },
    { ts: EXPERIMENT_V3, label: 'v3' },
    { ts: REAL_START, label: 'Real starts trading' },
    ...(real?.deposits ?? []).map((d) => ({ ts: d.ts, label: `Real: $${Number(d.amount.toFixed(2))} deposited` })),
  ].map(({ ts, label }) => ({
    index: allTs.length > 0 && ts >= allTs[0] ? allTs.findIndex((t) => t >= ts) : -1,
    label,
  }));

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { labels: { color: '#D1D5DB', boxWidth: 12 } },
      tooltip: {
        callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtUsdCents(ctx.parsed.y)}` },
      },
      seams: { marks: seamMarks },
    },
    scales: {
      x: { ticks: { color: '#6B7280', maxTicksLimit: 8 }, grid: { color: '#1F2937' } },
      y: {
        ticks: { color: '#6B7280', callback: (v) => `$${v.toLocaleString('en-US')}` },
        grid: { color: '#1F2937' },
      },
    },
  };

  return (
    <div className="grid lg:grid-cols-[1fr_300px] gap-4">
      <div className="rounded-xl bg-gray-800 border border-gray-700 p-4 min-w-0">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-white">Equity curve</h2>
          <div className="flex gap-1">
            {RANGES.map((r) => (
              <button
                key={r.label}
                type="button"
                onClick={() => setDays(r.days)}
                className={`px-2.5 py-1 rounded text-xs font-medium
                  ${days === r.days ? 'bg-gray-600 text-white' : 'bg-gray-900 text-gray-400 hover:text-gray-200'}`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
        <div className="relative h-72 lg:h-[420px]">
          {loading && allTs.length === 0
            ? <div className="h-full flex items-center justify-center text-gray-600">Loading…</div>
            : <Line data={{ labels, datasets }} options={options} plugins={[seamsPlugin]} />}
        </div>
        <p className="mt-3 text-xs text-gray-400">
          Real is my actual Polymarket US wallet, which started with $91.84 on December 20, 2026. It
          only includes copied trades the bot could fill there. Paper is scaled down from a $10,000
          start to $100. A real $100 would have done differently, because some copied trades would
          fall below the minimum order size.
        </p>
        {shows('top-50-consensus') && (
          <p className="mt-2 text-xs text-gray-400">
            Top 50 and Top 100 Consensus are new paper experiments, started on December 29, 2026.
            They bet only when 3 of the top 50, or 4 of the top 100, traders buy the same outcome
            within 24 hours. Neither trades real money.
          </p>
        )}
        {shows('hand-picked-mirror') && (
          <p className="mt-2 text-xs text-gray-400">
            Hand-Picked Mirror is another paper experiment, started on December 29, 2026. It copies
            ten traders I chose and never swaps them out. Its dashed line is a backtest, not a track
            record: I picked these traders in December 2026, after their results were known. It
            replays the bets Top 10 Mirror copied from them, and holds open bets at cost, which hides
            some of the ups and downs.
          </p>
        )}
      </div>
      <Standings rows={rows} rangeLabel={RANGES.find((r) => r.days === days).title} />
    </div>
  );
};

export default EquityChart;
