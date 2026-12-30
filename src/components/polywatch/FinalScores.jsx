import React from 'react';
import { fmtUsdCents, fmtPct, pnlClass } from './format';

const FinalScores = ({ algos }) => {
  if (algos.length === 0) return null;

  return (
    <div id="final-scores" className="scroll-mt-24 rounded-xl bg-gray-800 border border-gray-700 p-5">
      <h2 className="font-semibold text-white">Retired algos: final scores</h2>
      <p className="mt-1 mb-3 text-xs text-gray-500">
        Each started with $100 in paper money (scaled down from $10,000). None of them trade anymore.
      </p>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-gray-500 border-b border-gray-700">
            <th className="py-2 pr-4 font-medium">Algo</th>
            <th className="py-2 pr-4 font-medium text-right">Final equity</th>
            <th className="py-2 font-medium text-right">Return</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-700/60">
          {algos.map((algo) => (
            <tr key={algo.id} className="text-gray-300">
              <td className="py-2 pr-4">{algo.name}</td>
              <td className="py-2 pr-4 text-right font-mono">{fmtUsdCents(algo.equity)}</td>
              <td className={`py-2 text-right font-mono ${pnlClass(algo.returnPct)}`}>{fmtPct(algo.returnPct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default FinalScores;
