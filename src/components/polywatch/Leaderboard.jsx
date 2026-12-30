import React from 'react';
import { fmtPct, fmtSignedUsd, fmtUsdCents, pnlClass } from './format';
import { displayName, profileUrl } from './traderLinks';

const SEATS = 10;

// Keyed by the category labels the API sends (polywatch src/trading/roster-profile.ts).
const MARKET_STYLES = {
  'E-Sports': ['🎮', 'bg-violet-500/15 text-violet-300'],
  NFL: ['🏈', 'bg-orange-500/15 text-orange-300'],
  'College Football': ['🏟️', 'bg-yellow-500/15 text-yellow-300'],
  NBA: ['🏀', 'bg-rose-500/15 text-rose-300'],
  WNBA: ['🏀', 'bg-pink-500/15 text-pink-300'],
  'College Basketball': ['🎓', 'bg-amber-500/15 text-amber-300'],
  MLB: ['⚾', 'bg-red-500/15 text-red-300'],
  NHL: ['🏒', 'bg-sky-500/15 text-sky-300'],
  Soccer: ['⚽', 'bg-lime-500/15 text-lime-300'],
  Tennis: ['🎾', 'bg-lime-500/15 text-lime-300'],
  Golf: ['⛳', 'bg-green-500/15 text-green-300'],
  UFC: ['🥊', 'bg-red-500/15 text-red-300'],
  Cricket: ['🏏', 'bg-teal-500/15 text-teal-300'],
  'Formula 1': ['🏎️', 'bg-red-500/15 text-red-300'],
  'Other Sports': ['🏅', 'bg-yellow-500/15 text-yellow-300'],
  Crypto: ['🪙', 'bg-amber-500/15 text-amber-300'],
  Economy: ['🏦', 'bg-teal-500/15 text-teal-300'],
  Geopolitics: ['🌍', 'bg-cyan-500/15 text-cyan-300'],
  'US Politics': ['🇺🇸', 'bg-indigo-500/20 text-indigo-300'],
  Politics: ['🗳️', 'bg-indigo-500/20 text-indigo-300'],
  Tech: ['💻', 'bg-cyan-500/15 text-cyan-300'],
  Culture: ['🎬', 'bg-fuchsia-500/15 text-fuchsia-300'],
  Weather: ['⛅', 'bg-sky-500/15 text-sky-300'],
};
const DEFAULT_MARKET_STYLE = ['🎲', 'bg-gray-500/20 text-gray-300'];

const MarketTag = ({ market }) => {
  const [emoji, color] = MARKET_STYLES[market] ?? DEFAULT_MARKET_STYLE;
  return (
    <span className={`whitespace-nowrap rounded-md px-2 py-0.5 text-sm font-medium ${color}`}>
      <span aria-hidden="true">{emoji}</span> {market}
    </span>
  );
};

const Leaderboard = ({ algo, traders, realTraders }) => {
  const roster = algo?.config?.roster ?? [];
  if (roster.length === 0) return null;
  const profiles = algo.config.profiles ?? {};
  const copied = new Map(traders.map((t) => [t.wallet, t]));
  const realCopied = new Map(realTraders.map((t) => [t.wallet, t]));
  const firstOpen = roster.length + 1;

  return (
    <section aria-labelledby="leaderboard-heading" className="mb-8 rounded-xl bg-gray-800 border border-gray-700 p-5 sm:p-6">
      <h2 id="leaderboard-heading" className="text-2xl font-bold text-white">Top 10 Leaderboard</h2>
      <p className="mt-1 text-sm text-gray-400">
        The traders Top 10 Mirror is copying right now. Lifetime PnL is their own; paper and
        real PnL are what copying them has made or lost. Real is my actual wallet since
        December 20, after fees, as a percentage of what it bet.
      </p>

      <ol className="mt-4 divide-y divide-gray-700">
        {roster.map((trader, i) => {
          const { lifetimePnl, topMarkets } = profiles[trader.wallet] ?? {};
          const ours = copied.get(trader.wallet);
          const real = realCopied.get(trader.wallet);
          return (
            <li
              key={trader.wallet}
              className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-baseline gap-y-1 py-3 lg:grid-cols-[2.25rem_minmax(0,14rem)_minmax(0,1fr)_auto] lg:gap-x-4"
            >
              <span className="text-lg font-bold tabular-nums text-gray-400">{i + 1}.</span>
              <a
                href={profileUrl(trader)}
                target="_blank"
                rel="noopener noreferrer"
                className="justify-self-start max-w-full truncate text-lg font-semibold text-blue-400 underline underline-offset-4 decoration-blue-400/40 hover:text-blue-300 hover:decoration-blue-300"
              >
                {displayName(trader)}
              </a>
              <span className="col-start-2 flex flex-wrap items-baseline gap-1.5 text-gray-400 lg:col-start-auto">
                {topMarkets?.length > 0 && (
                  <>
                    Top Markets:
                    {topMarkets.map((m) => <MarketTag key={m} market={m} />)}
                  </>
                )}
              </span>
              <span className="col-start-2 text-gray-400 lg:col-start-auto lg:text-right">
                {lifetimePnl != null && (
                  <span className="block">
                    Lifetime PnL:{' '}
                    <span className={`font-semibold tabular-nums ${pnlClass(lifetimePnl)}`}>
                      {fmtUsdCents(lifetimePnl)}
                    </span>
                  </span>
                )}
                {ours && (
                  <span className="block text-sm">
                    Paper PnL:{' '}
                    <span className={`font-semibold tabular-nums ${pnlClass(ours.pnl)}`}>
                      {fmtSignedUsd(ours.pnl)} ({fmtPct(ours.returnPct)})
                    </span>
                  </span>
                )}
                {realTraders.length > 0 && (
                  <span className="block text-sm">
                    Real PnL:{' '}
                    {real?.pnlPct != null ? (
                      <>
                        <span className={`font-semibold tabular-nums ${pnlClass(real.pnlPct)}`}>
                          {fmtPct(real.pnlPct / 100)}
                        </span>
                        {` on ${real.positions} ${real.positions === 1 ? 'bet' : 'bets'}`}
                      </>
                    ) : 'no bets yet'}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>

      {firstOpen <= SEATS && (
        <p className="border-t border-gray-700 pt-3 text-sm text-gray-400">
          {firstOpen === SEATS ? `Seat ${SEATS} is` : `Seats ${firstOpen}–${SEATS} are`} open until another trader qualifies.
        </p>
      )}
    </section>
  );
};

export default Leaderboard;
