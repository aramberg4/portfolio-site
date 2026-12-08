import React, { useEffect, useMemo, useState } from 'react';
import { Bar, Line } from 'react-chartjs-2';

// Same colors as TEAM_COLORS in FantasyFootball.jsx for the four playoff teams
const COLORS = { 10: '#6366F1', 2: '#10B981', 6: '#EC4899', 3: '#F59E0B' };

const CARD = { backgroundColor: '#1f2937', border: '1px solid #374151', padding: '1.5rem', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' };
const TOOLTIP = {
  backgroundColor: 'rgba(17, 24, 39, 0.95)', titleColor: '#F9FAFB', bodyColor: '#E5E7EB',
  borderColor: '#4B5563', borderWidth: 1, cornerRadius: 8, padding: 12,
};
const AXIS = { ticks: { color: '#9CA3AF' }, grid: { color: '#374151' } };
const pct = (p) => `${Math.round(p * 100)}%`;
const firstName = (owner) => owner.split(' ')[0];

function SectionTitle({ title, subtitle }) {
  return (
    <>
      <h3 className="font-bold text-white text-center" style={{ fontSize: '1.125rem', marginBottom: '0.25rem' }}>{title}</h3>
      <p className="text-center" style={{ color: '#6b7280', fontSize: '0.75rem', marginBottom: '1.5rem' }}>{subtitle}</p>
    </>
  );
}

export default function PlayoffForecast2026() {
  const [f, setF] = useState(null);

  useEffect(() => {
    fetch('/fantasy-playoff-forecast-2026.json')
      .then((res) => (res.ok ? res.json() : null))
      .then(setF)
      .catch(() => setF(null));
  }, []);

  const byId = useMemo(() => (f ? Object.fromEntries(f.teams.map((t) => [t.teamId, t])) : {}), [f]);

  const winChart = useMemo(() => {
    if (!f) return null;
    return {
      data: {
        labels: f.opponents.map((o) => `vs ${o.owner}`),
        datasets: [{
          label: 'Austin win chance',
          data: f.opponents.map((o) => Math.round(o.winProb * 1000) / 10),
          backgroundColor: f.opponents.map((o) => `${COLORS[o.teamId]}CC`),
          borderColor: f.opponents.map((o) => COLORS[o.teamId]),
          borderWidth: 2,
          borderRadius: 6,
        }],
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            ...TOOLTIP,
            callbacks: {
              label: (item) => `Austin wins ${item.parsed.x}% of ${f.sims.toLocaleString()} simulations`,
              afterLabel: (item) => {
                const o = f.opponents[item.dataIndex];
                const t = byId[o.teamId];
                return `${firstName(o.owner)} projects ${t.round1.mean} (middle 80%: ${t.round1.p10}–${t.round1.p90})`;
              },
            },
          },
        },
        scales: {
          x: { ...AXIS, min: 50, max: 100, title: { display: true, text: 'Austin win chance (%)', color: '#9CA3AF' } },
          y: { ticks: { color: '#E5E7EB', font: { size: 13 } }, grid: { display: false } },
        },
      },
    };
  }, [f, byId]);

  const distChart = useMemo(() => {
    if (!f) return null;
    const half = f.distribution.binWidth / 2;
    return {
      data: {
        labels: f.distribution.binStarts.map((x) => x + half),
        datasets: f.teams.map((t) => ({
          label: t.owner,
          data: t.round1.histogram,
          borderColor: COLORS[t.teamId],
          backgroundColor: `${COLORS[t.teamId]}22`,
          fill: true, tension: 0.35, pointRadius: 0, borderWidth: t.teamId === 10 ? 3 : 2,
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: '#D1D5DB', boxWidth: 12 } },
          tooltip: { ...TOOLTIP, callbacks: { title: (items) => `${items[0].label - half}–${Number(items[0].label) + half} pts`, label: (i) => `${i.dataset.label}: ${i.parsed.y}%` } },
        },
        scales: {
          x: { ...AXIS, title: { display: true, text: 'Weeks 14 + 15 combined points', color: '#9CA3AF' }, ticks: { color: '#9CA3AF', maxTicksLimit: 10 } },
          y: { ...AXIS, beginAtZero: true, title: { display: true, text: '% of simulations', color: '#9CA3AF' } },
        },
      },
    };
  }, [f]);

  const weekChart = useMemo(() => {
    if (!f) return null;
    const lu = (t, wk) => t.lineups.find((l) => l.week === wk);
    const mk = (label, wk, key, color, stack) => ({
      label, stack, backgroundColor: color, borderRadius: 4,
      data: f.teams.map((t) => lu(t, wk)[key] + (key === 'offense' ? lu(t, wk).bias : 0)),
    });
    return {
      data: {
        labels: f.teams.map((t) => firstName(t.owner)),
        datasets: [
          mk('Wk 14 offense', 14, 'offense', '#22d3ee', 'w14'),
          mk('Wk 14 IDP / K / DST', 14, 'defense', '#0e7490', 'w14'),
          mk('Wk 15 offense', 15, 'offense', '#a78bfa', 'w15'),
          mk('Wk 15 IDP / K / DST', 15, 'defense', '#6d28d9', 'w15'),
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#D1D5DB', boxWidth: 12 } },
          tooltip: {
            ...TOOLTIP,
            callbacks: {
              label: (i) => `${i.dataset.label}: ${i.parsed.y.toFixed(1)}`,
              footer: (items) => {
                const t = f.teams[items[0].dataIndex];
                return t.lineups.map((l) => `Wk ${l.week} total: ${l.total}`).join('\n');
              },
            },
          },
        },
        scales: {
          x: { stacked: true, ticks: { color: '#E5E7EB' }, grid: { display: false } },
          y: { ...AXIS, stacked: true, title: { display: true, text: 'Projected points', color: '#9CA3AF' } },
        },
      },
    };
  }, [f]);

  const trendChart = useMemo(() => {
    if (!f) return null;
    return {
      data: {
        labels: f.teams[0].weeklyScores.map((_, i) => `Wk ${i + 1}`),
        datasets: f.teams.map((t) => ({
          label: t.owner, data: t.weeklyScores, borderColor: COLORS[t.teamId], backgroundColor: COLORS[t.teamId],
          tension: 0.25, pointRadius: 3, borderWidth: t.teamId === 10 ? 3 : 2,
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: '#D1D5DB', boxWidth: 12 } }, tooltip: TOOLTIP },
        scales: { x: { ...AXIS, grid: { display: false } }, y: { ...AXIS, title: { display: true, text: 'Points', color: '#9CA3AF' } } },
      },
    };
  }, [f]);

  if (!f) return null;

  const rec = f.recommendation;
  const updated = new Date(f.generatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Recommendation + win chances */}
      <div className="rounded-xl" style={CARD}>
        <SectionTitle
          title="2026 Playoff Pick: Round 1 Forecast (Weeks 14–15)"
          subtitle={`Austin is the 1 seed and picks his round 1 opponent · ${f.sims.toLocaleString()} simulations · Updated ${updated}`}
        />
        <div className="text-center" style={{ marginBottom: '1.25rem' }}>
          <div style={{ color: '#9ca3af', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>The pick</div>
          <div className="font-bold" style={{ color: COLORS[rec.teamId], fontSize: '1.75rem', lineHeight: 1.2 }}>{rec.owner}</div>
          <div style={{ color: '#d1d5db', fontSize: '0.875rem' }}>
            Austin wins round 1 in {pct(rec.winProb)} of simulations against {firstName(rec.owner)}
            {rec.tiebreakUsed ? ' (decided on the weeks 16–17 tiebreaker)' : ''}
          </div>
        </div>
        <div style={{ height: 200 }}>
          <Bar data={winChart.data} options={winChart.options} />
        </div>
      </div>

      {/* Distributions */}
      <div className="rounded-xl" style={CARD}>
        <SectionTitle title="Projected Round 1 Totals" subtitle="How often each team lands at each two-week score · Less overlap with Austin's curve means a safer matchup" />
        <div style={{ height: 320 }}>
          <Line data={distChart.data} options={distChart.options} />
        </div>
      </div>

      {/* Week-by-week projections */}
      <div className="rounded-xl" style={CARD}>
        <SectionTitle title="Projected Points by Week" subtitle="Best projected lineup, split into offense and IDP / K / D/ST · Offense includes each team's season over- or under-performance vs ESPN" />
        <div style={{ height: 320 }}>
          <Bar data={weekChart.data} options={weekChart.options} />
        </div>
      </div>

      {/* Season trend */}
      <div className="rounded-xl" style={CARD}>
        <SectionTitle title="Regular Season Scoring" subtitle="Weekly totals, weeks 1–13 · Hover a week for all four teams" />
        <div style={{ height: 300 }}>
          <Line data={trendChart.data} options={trendChart.options} />
        </div>
      </div>

      {/* Key factors per opponent */}
      <div className="grid grid-cols-1 md:grid-cols-3" style={{ gap: '1rem' }}>
        {f.opponents.map((o) => {
          const t = byId[o.teamId];
          const kf = t.keyFactors;
          const empty = [...new Set(t.lineups.flatMap((l) => l.emptySlots))];
          return (
            <div key={o.teamId} className="rounded-xl" style={{ ...CARD, padding: '1.25rem', borderTop: `3px solid ${COLORS[o.teamId]}` }}>
              <div className="font-bold text-white" style={{ fontSize: '1rem' }}>{t.owner}</div>
              <div style={{ color: '#6b7280', fontSize: '0.75rem', marginBottom: '0.75rem' }}>
                Seed {t.seed} · {t.record} · {t.name}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
                <Stat label="Austin wins" value={pct(o.winProb)} color={COLORS[o.teamId]} />
                <Stat label="Proj. wk 14+15" value={t.round1.mean} />
                <Stat label="Last 3 wks" value={t.weeklyScores.slice(-3).join(' · ')} small />
              </div>
              <FactorList label="Byes" items={kf.byes} />
              <FactorList label="Empty lineup slots" items={empty.map((s) => `No ${s} on roster`)} />
              <FactorList label="Injuries" items={kf.injuries} />
              <FactorList label="Heating up (last 4 vs season PPG)" items={kf.hot.slice(0, 3).map((h) => `${h.name}: ${h.last4PPG} vs ${h.seasonPPG}`)} />
              <FactorList
                label="Soft matchups"
                items={kf.bestMatchups.slice(0, 3).map((m) => `Wk ${m.week} ${m.name} vs ${m.opp} (#${m.rank} vs ${m.pos})`)}
                tone="#34d399"
              />
              <FactorList
                label="Tough matchups"
                items={kf.worstMatchups.slice(0, 3).map((m) => `Wk ${m.week} ${m.name} vs ${m.opp} (#${m.rank} vs ${m.pos})`)}
                tone="#f87171"
              />
            </div>
          );
        })}
      </div>

      {/* Method */}
      <div className="rounded-xl" style={{ ...CARD, padding: '1.25rem 1.5rem', boxShadow: 'none' }}>
        <p style={{ color: '#d1d5db', fontSize: '0.8rem', fontWeight: 600, margin: '0 0 0.5rem' }}>How the model works</p>
        <ul style={{ color: '#9ca3af', fontSize: '0.8rem', lineHeight: 1.6, margin: 0, paddingLeft: '1.1rem', listStyle: 'disc' }}>
          {f.assumptions.map((a) => <li key={a}>{a}</li>)}
          <li>{f.dvpRankNote}</li>
        </ul>
      </div>
    </div>
  );
}

function Stat({ label, value, color = '#F9FAFB', small = false }) {
  return (
    <div>
      <div style={{ color: '#6b7280', fontSize: '0.65rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</div>
      <div className="font-bold" style={{ color, fontSize: small ? '0.8rem' : '1.1rem', marginTop: small ? '0.2rem' : 0 }}>{value}</div>
    </div>
  );
}

function FactorList({ label, items, tone = '#d1d5db' }) {
  if (!items || items.length === 0) return null;
  return (
    <div style={{ marginTop: '0.6rem' }}>
      <div style={{ color: '#6b7280', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</div>
      <ul style={{ margin: '0.15rem 0 0', padding: 0, listStyle: 'none' }}>
        {items.map((i) => <li key={i} style={{ color: tone, fontSize: '0.8rem', lineHeight: 1.5 }}>{i}</li>)}
      </ul>
    </div>
  );
}
