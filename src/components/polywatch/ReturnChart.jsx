import React from 'react';
import {
  Chart as ChartJS, LinearScale, LineController, LineElement, PointElement,
  BarController, BarElement, Interaction, Tooltip, Legend,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { useCoverage, useEquitySeries, useRealEquity } from '../../hooks/usePolywatch';
import { ALGO_COLORS, FALLBACK_COLOR, MISSED_COLOR, REAL_COLOR, REAL_START, fmtPct } from './format';

ChartJS.register(
  LinearScale, LineController, LineElement, PointElement, BarController, BarElement, Tooltip, Legend,
);

// The lines have a point per snapshot and the bars one per day, so Chart.js's
// "index" mode can't pair them. This takes each dataset's nearest point instead.
Interaction.modes.nearestPerDataset = (chart, e) =>
  chart.getSortedVisibleDatasetMetas().flatMap(({ data, index: datasetIndex }) => {
    let index = -1;
    data.forEach((el, i) => {
      if (index < 0 || Math.abs(el.x - e.x) < Math.abs(data[index].x - e.x)) index = i;
    });
    return index < 0 ? [] : [{ element: data[index], datasetIndex, index }];
  });

/** Last equity at or before `ts`; null when the series starts later. */
const equityAt = (series, ts) => {
  let last = null;
  for (const s of series) {
    if (s.ts > ts) break;
    last = s.equity;
  }
  return last;
};

/** The viewer's local days from `from` to `to`, each as unix seconds { start, noon, end }. */
const localDays = (from, to) => {
  const at = (d, hours) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), hours).getTime() / 1000;
  const days = [];
  for (let d = new Date(from * 1000); at(d, 0) <= to; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    days.push({ start: at(d, 0), noon: at(d, 12), end: at(d, 24) });
  }
  return days;
};

const fmtDay = (ts) => new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * Paper and real as % return since the real wallet's first day, so their moves compare
 * directly, over bars of how many of paper's bets the real wallet missed each day.
 */
const ReturnChart = ({ algo }) => {
  const nowTs = Math.floor(Date.now() / 1000);
  // One extra day so the paper snapshot just before the start is in range.
  const days = Math.ceil((nowTs - REAL_START) / 86400) + 1;
  const { series } = useEquitySeries([algo.id], days);
  const real = useRealEquity(days);
  const bets = useCoverage();

  const paper = series[algo.id] || [];
  // Growth is the real book's value with deposits left out, so money added to the wallet isn't a return.
  const realSeries = (real?.series || []).map((p) => ({ ts: p.ts, equity: p.growth ?? p.equity }));
  const realNow = real?.growth ?? real?.equity;
  const paperBase = equityAt(paper, REAL_START) ?? paper[0]?.equity;
  const realBase = realSeries[0]?.equity;
  const ready = paperBase > 0 && realBase > 0;

  // The paper curve's timestamps, from the start to a live "now" point.
  const allTs = [REAL_START, ...paper.map((s) => s.ts).filter((ts) => ts > REAL_START && ts < nowTs), nowTs];
  const returns = (points, base, current) => allTs.map((ts) => ({
    x: ts,
    y: (ts === nowTs ? current : equityAt(points, ts) ?? base) / base - 1,
  }));

  const dayList = localDays(REAL_START, nowTs);
  const missedBars = dayList.map(({ start, noon, end }) => {
    const made = bets.filter((b) => b.ts >= start && b.ts < end);
    return { x: noon, y: made.filter((b) => b.missed).length, made: made.length };
  });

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
    line('Real Top 10 Mirror', returns(realSeries, realBase, realNow), REAL_COLOR),
  ] : [];
  const showMissed = ready && bets.length > 0;
  if (showMissed) {
    datasets.push({
      type: 'bar',
      label: 'Bets real missed',
      data: missedBars,
      yAxisID: 'missed',
      backgroundColor: MISSED_COLOR.bg,
      order: 1, // behind the lines
    });
  }

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'nearestPerDataset', intersect: false },
    plugins: {
      legend: { labels: { color: '#D1D5DB', boxWidth: 12 } },
      tooltip: {
        callbacks: {
          title: (items) => (items.length > 0 ? fmtDay(items[0].parsed.x) : ''),
          label: (ctx) => `${ctx.dataset.label}: ${ctx.dataset.type === 'bar'
            ? `${ctx.raw.y} of ${ctx.raw.made} that day`
            : fmtPct(ctx.parsed.y)}`,
        },
      },
    },
    scales: {
      x: {
        type: 'linear',
        offset: false, // a bar dataset turns this on, padding both ends with empty days
        min: dayList[0].start,
        max: dayList[dayList.length - 1].end,
        afterBuildTicks: (axis) => { axis.ticks = dayList.map(({ noon }) => ({ value: noon })); },
        ticks: { color: '#6B7280', maxTicksLimit: 8, maxRotation: 0, autoSkipPadding: 12, callback: fmtDay },
        grid: { color: '#1F2937', offset: false },
      },
      y: {
        ticks: { color: '#6B7280', callback: (v) => `${Math.round(v * 100)}%` },
        grid: { color: '#1F2937' },
      },
      missed: {
        display: showMissed,
        position: 'right',
        min: 0,
        // Headroom keeps the bars in the lower half, clear of most of the lines.
        suggestedMax: 2 * Math.max(1, ...missedBars.map((b) => b.y)),
        ticks: { color: MISSED_COLOR.border, precision: 0 },
        title: { display: true, text: 'Bets missed', color: MISSED_COLOR.border },
        grid: { drawOnChartArea: false },
      },
    },
  };

  return (
    <div className="rounded-xl bg-gray-800 border border-gray-700 p-4 min-w-0">
      <h2 className="font-semibold text-white mb-3">Return since December 20</h2>
      <div className="relative h-72 lg:h-[420px]">
        {ready
          ? <Line data={{ datasets }} options={options} />
          : <div className="h-full flex items-center justify-center text-gray-600">Loading…</div>}
      </div>
      <p className="mt-3 text-xs text-gray-400">
        Both start at 0% on December 20, 2026, the day the real wallet began trading.
        {showMissed && ' Red bars count the bets paper made each day that the real wallet never got into.'}
      </p>
    </div>
  );
};

export default ReturnChart;
