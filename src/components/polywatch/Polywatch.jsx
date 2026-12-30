import React from 'react';
import { useAlgos } from '../../hooks/usePolywatch';
import { EXPERIMENT_START } from './format';
import EquityChart from './EquityChart';
import Leaderboard from './Leaderboard';
import FillTicker from './FillTicker';
import AlgoDetail from './AlgoDetail';
import FinalScores from './FinalScores';

const Polywatch = () => {
  const { algos: allAlgos, error, loading } = useAlgos();
  // Retired algos (API status 'retired') only appear in the final scores table.
  const algos = allAlgos.filter((a) => a.status !== 'retired');
  const retiredAlgos = allAlgos.filter((a) => a.status === 'retired');
  const day = Math.max(1, Math.ceil((Date.now() / 1000 - EXPERIMENT_START) / 86400));

  return (
    <div className="min-h-screen bg-gray-900 pt-24 pb-16">
      <div className="max-w-6xl mx-auto px-4 text-gray-300">
      <div className="mb-8">
        <div className="flex items-baseline justify-between">
          <h1 className="text-3xl font-bold text-white">Polywatch: Paper vs Real Trading</h1>
          <span className="font-mono text-xs text-gray-500 uppercase tracking-widest">
            Day {day} · live · updates 60s
          </span>
        </div>
        <p className="mt-2 text-gray-400 max-w-3xl">
          Top 10 Mirror copies the most profitable bettors on Polymarket's all-time
          leaderboard, buying when they buy and selling when they sell. The paper version started
          with $100 on July 28, 2026 (scaled down from $10,000, the figure older write-ups use).
          The real version has traded my own money since December 20, 2026. Six other paper
          algorithms are now retired:{' '}
          <a href="#final-scores" className="text-blue-400 hover:text-blue-300 underline underline-offset-2">
            see their final scores
          </a>
          .{' '}
          <a href="/polywatch-day100" className="text-blue-400 hover:text-blue-300 underline underline-offset-2">
            Read the day-100 write-up →
          </a>
        </p>
      </div>

      {error && (
        <div className="mb-6 rounded-lg border border-red-800 bg-red-950/50 p-4 text-red-300">
          Could not reach the polywatch API. It may be restarting — try again shortly.
        </div>
      )}
      {loading && <div className="text-gray-500">Loading…</div>}

      <Leaderboard algo={algos[0] ?? null} />
      {algos.length > 0 && (
        <div className="mb-4">
          <EquityChart algos={algos} />
        </div>
      )}
      <FillTicker algos={algos} />
      <AlgoDetail algo={algos[0] ?? null} />
      <FinalScores algos={retiredAlgos} />
      </div>
    </div>
  );
};

export default Polywatch;
