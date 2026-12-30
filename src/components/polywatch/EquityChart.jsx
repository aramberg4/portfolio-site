import React, { useState } from 'react';
import {
  Chart as ChartJS, LinearScale, CategoryScale, LineController, LineElement,
  PointElement, Tooltip, Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { useEquitySeries, useRealEquity } from '../../hooks/usePolywatch';
import { ALGO_COLORS, FALLBACK_COLOR, REAL_COLOR, EXPERIMENT_V2, EXPERIMENT_V3, REAL_START, fmtUsdCents } from './format';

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
  { label: '7d', days: 7 },
  { label: '30d', days: 30 },
  { label: 'All', days: 365 },
];

const EquityChart = ({ algos }) => {
  const [days, setDays] = useState(30);
  const algoIds = algos.map((a) => a.id);
  const { series, loading } = useEquitySeries(algoIds, days);
  const real = useRealEquity(days);

  // Union of timestamps across algos, as labels. Snapshots are only written
  // hourly (plus on fills), so append a live "now" point from the 60s-polled
  // algo summaries — otherwise the curve's right edge can lag live equity by
  // up to an hour while the stats below show the current number.
  const snapTs = [...new Set(Object.values(series).flat().map((s) => s.ts))].sort((a, b) => a - b);
  const nowTs = Math.floor(Date.now() / 1000);
  const allTs = snapTs.length > 0 ? [...new Set([...snapTs, nowTs])].sort((a, b) => a - b) : snapTs;
  const labels = allTs.map((ts) =>
    new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  );

  const datasets = algos.map((algo) => {
    const color = ALGO_COLORS[algo.id] || FALLBACK_COLOR;
    const byTs = new Map((series[algo.id] || []).map((s) => [s.ts, s.equity]));
    if (snapTs.length > 0 && typeof algo.equity === 'number') byTs.set(nowTs, algo.equity);
    // Carry the last known equity forward across gaps so lines stay continuous
    let last = null;
    const data = allTs.map((ts) => {
      if (byTs.has(ts)) last = byTs.get(ts);
      return last;
    });
    return {
      label: algo.name,
      data,
      borderColor: color.border,
      backgroundColor: color.bg,
      borderWidth: 2,
      pointRadius: 0,
      pointHitRadius: 8,
      spanGaps: true,
      tension: 0.2,
    };
  });

  // The real wallet, read at the paper curve's timestamps so adding it doesn't
  // stretch the axis. Null before it went live, so its line starts there.
  if (real?.series.length > 0) {
    let i = -1;
    const data = allTs.map((ts) => {
      if (ts === nowTs) return real.equity;
      while (i + 1 < real.series.length && real.series[i + 1].ts <= ts) i += 1;
      return i < 0 ? null : real.series[i].equity;
    });
    datasets.push({
      label: 'Real Top 10 Mirror',
      data,
      borderColor: REAL_COLOR.border,
      backgroundColor: REAL_COLOR.bg,
      borderWidth: 2,
      pointRadius: 0,
      pointHitRadius: 8,
      tension: 0.2,
    });
  }

  // First snapshot at or after each seam. A seam older than the visible range
  // gets −1 (not drawn) — otherwise findIndex would clamp it to the left edge.
  const seamMarks = [
    { ts: EXPERIMENT_V2, label: 'v2 reset' },
    { ts: EXPERIMENT_V3, label: 'v3' },
    { ts: REAL_START, label: 'Real starts trading' },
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
    </div>
  );
};

export default EquityChart;
