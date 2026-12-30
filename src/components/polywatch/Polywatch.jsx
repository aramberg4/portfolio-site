import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAlgoDetail, useAlgos, useTraderPnl } from '../../hooks/usePolywatch';
import { EXPERIMENT_START } from './format';
import EquityChart from './EquityChart';
import ReturnChart from './ReturnChart';
import Leaderboard from './Leaderboard';
import TraderPnl from './TraderPnl';
import FillTicker from './FillTicker';
import { AlgoStats, ClosedTrades, OpenPositions } from './AlgoDetail';
import FinalScores from './FinalScores';
import { TabList, TabPanel } from './Tabs';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'open', label: 'Open positions' },
  { id: 'closed', label: 'Closed trades' },
  { id: 'traders', label: 'All-Time PnL by Trader' },
  { id: 'retired', label: 'Retired algos' },
];

const Polywatch = () => {
  const { algos: allAlgos, error, loading } = useAlgos();
  // Retired algos (API status 'retired') only appear in the final scores table.
  const retiredAlgos = allAlgos.filter((a) => a.status === 'retired');
  // The page is about Top 10. The other active algos only get a line on the equity chart.
  const algo = allAlgos.find((a) => a.id === 'top-10-mirror') ?? null;
  const experiments = ['top-50-consensus', 'top-100-consensus', 'hand-picked-mirror']
    .map((id) => allAlgos.find((a) => a.id === id && a.status !== 'retired'))
    .filter(Boolean);
  const { traders, realTraders, loading: tradersLoading } = useTraderPnl(algo?.id ?? null);
  const { openPositions, closedPositions, loading: positionsLoading } = useAlgoDetail(algo?.id ?? null);

  // The tab lives in the URL (?tab=closed) so it survives a refresh and can be linked.
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.id === params.get('tab'))?.id ?? TABS[0].id;
  const selectTab = (id) => setParams(id === TABS[0].id ? {} : { tab: id }, { replace: true });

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
          <Link to="?tab=retired" replace className="text-blue-400 hover:text-blue-300 underline underline-offset-2">
            see their final scores
          </Link>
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

      {allAlgos.length > 0 && (
        <>
          <TabList tabs={TABS} active={tab} onSelect={selectTab} />
          <TabPanel id="overview" active={tab}>
            {algo && (
              <div className="mb-4">
                <EquityChart algos={[algo, ...experiments]} />
              </div>
            )}
            {algo && (
              <div className="mb-4">
                <ReturnChart algo={algo} />
              </div>
            )}
            {algo && <FillTicker algos={[algo]} />}
            <AlgoStats algo={algo} />
            <Leaderboard algo={algo} traders={traders} realTraders={realTraders} />
          </TabPanel>
          <TabPanel id="open" active={tab}>
            <OpenPositions openPositions={openPositions} loading={positionsLoading} />
          </TabPanel>
          <TabPanel id="closed" active={tab}>
            <ClosedTrades algo={algo} closedPositions={closedPositions} loading={positionsLoading} />
          </TabPanel>
          <TabPanel id="traders" active={tab}>
            <TraderPnl algo={algo} traders={traders} realTraders={realTraders} loading={tradersLoading} />
          </TabPanel>
          <TabPanel id="retired" active={tab}>
            <FinalScores algos={retiredAlgos} />
          </TabPanel>
        </>
      )}
      </div>
    </div>
  );
};

export default Polywatch;
