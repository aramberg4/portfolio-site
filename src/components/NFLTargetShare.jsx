import React, { useState, useEffect } from 'react';
import {
  Chart as ChartJS,
  ArcElement,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Title
} from 'chart.js';
import { Pie, Line } from 'react-chartjs-2';
import NFLDataService from '../utils/nflDataService';
import { nflTeams, getTeamById } from '../utils/nflTeams';
import { ChevronDownIcon, ArrowPathIcon } from '@heroicons/react/24/outline';

// Register Chart.js components
ChartJS.register(ArcElement, LineElement, PointElement, CategoryScale, LinearScale, Tooltip, Legend, Title);

// Each team's top 5 get two team colors, then white, gray and black, so a
// player keeps one color on the line graph, the pie and the table.
// Teams with one team color (or two near-identical ones) get a lighter shade
// of it as their second color.
const TEAM_PLAYER_COLORS = {
  'KC': ['#E31837', '#FFB81C'],   // Chiefs red, gold
  'BUF': ['#00338D', '#C60C30'],  // Bills blue, red
  'LAR': ['#003594', '#FFA300'],  // Rams blue, gold
  'TB': ['#D50A0A', '#FF7900'],   // Bucs red, orange
  'DAL': ['#003594', '#7390C4'],  // Cowboys blue, light blue
  'GB': ['#203731', '#FFB612'],   // Packers green, gold
  'SF': ['#AA0000', '#B3995D'],   // 49ers red, gold
  'MIA': ['#008E97', '#FC4C02'],  // Dolphins aqua, orange
  'MIN': ['#4F2683', '#FFC62F'],  // Vikings purple, gold
  'CHI': ['#0B162A', '#C83803'],  // Bears navy, orange
  'CIN': ['#FB4F14', '#FD9E7E'],  // Bengals orange, light orange
  'NE': ['#002244', '#C60C30'],   // Patriots navy, red
  'NYJ': ['#125740', '#7DA396'],  // Jets green, light green
  'LV': ['#A5ACAF', '#D1D5DB'],   // Raiders silver, light silver
  'LAC': ['#0080C6', '#FFC20E'],  // Chargers blue, gold
  'DEN': ['#FB4F14', '#002244'],  // Broncos orange, navy
  'PIT': ['#FFB612', '#FFD77D'],  // Steelers gold, light gold
  'CLE': ['#311D00', '#FF3C00'],  // Browns brown, orange
  'BAL': ['#241773', '#9E7C0C'],  // Ravens purple, gold
  'TEN': ['#0C2340', '#4B92DB'],  // Titans navy, blue
  'IND': ['#002C5F', '#738BA7'],  // Colts blue, light blue
  'HOU': ['#03202F', '#A71930'],  // Texans navy, red
  'JAX': ['#006778', '#D7A22A'],  // Jaguars teal, gold
  'WAS': ['#5A1414', '#FFB612'],  // Commanders burgundy, gold
  'NYG': ['#0B2265', '#A71930'],  // Giants blue, red
  'PHI': ['#004C54', '#739DA1'],  // Eagles green, light green
  'SEA': ['#002244', '#69BE28'],  // Seahawks navy, green
  'ARI': ['#97233F', '#FFB612'],  // Cardinals red, gold
  'ATL': ['#A71930', '#CF818D'],  // Falcons red, light red
  'CAR': ['#0085CA', '#73BCE2'],  // Panthers blue, light blue
  'NO': ['#D3BC8D', '#E7DAC0'],   // Saints gold, light gold
  'DET': ['#0076B6', '#73B4D7']   // Lions blue, light blue
};
const NEUTRAL_PLAYER_COLORS = ['#FFFFFF', '#9CA3AF', '#000000'];
const OTHER_COLOR = '#6B7280';
const TOP_N = 5;

const getPlayerPalette = (teamId) => [
  ...(TEAM_PLAYER_COLORS[teamId] || ['#60A5FA', '#34D399']),
  ...NEUTRAL_PLAYER_COLORS
];

// Black and the darker team colors (navies, maroons) nearly vanish as thin
// lines on the gray card, so every line gets the same soft white glow.
const lineGlow = {
  id: 'lineGlow',
  beforeDatasetDraw(chart) {
    chart.ctx.save();
    chart.ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
    chart.ctx.shadowBlur = 6;
  },
  afterDatasetDraw(chart) {
    chart.ctx.restore();
  }
};

const tooltipStyle = {
  backgroundColor: 'rgba(17, 24, 39, 0.9)',
  titleColor: '#F9FAFB',
  bodyColor: '#E5E7EB',
  borderColor: '#4B5563',
  borderWidth: 1,
  cornerRadius: 8
};

const legendLabels = { color: '#E5E7EB', usePointStyle: true, pointStyle: 'circle', padding: 16 };

const toShare = (targets, total) => (total > 0 ? Math.round((targets / total) * 1000) / 10 : 0);

const NFLTargetShare = () => {
  const [selectedTeam, setSelectedTeam] = useState('KC'); // Default to Chiefs
  const [weeks, setWeeks] = useState([]); // [{ week, players }] for the selected team
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [teamDropdownOpen, setTeamDropdownOpen] = useState(false);
  const [season, setSeason] = useState(null); // Track which season's data we're showing
  const [dataNotice, setDataNotice] = useState(null); // Track any important notices about the data

  // Helper function to get team primary color (avatar fallback when there's no photo)
  const getTeamColor = (teamId) => {
    const teamColors = {
      'KC': '#E31837',   // Chiefs red
      'BUF': '#00338D',  // Bills blue
      'LAR': '#003594',  // Rams blue
      'TB': '#D50A0A',   // Bucs red
      'DAL': '#003594',  // Cowboys blue
      'GB': '#203731',   // Packers green
      'SF': '#AA0000',   // 49ers red
      'MIA': '#008E97',  // Dolphins teal
      'MIN': '#4F2683',  // Vikings purple
      'CHI': '#0B162A',  // Bears navy
      'NE': '#002244',   // Patriots navy
      'NYJ': '#125740',  // Jets green
      'LV': '#000000',   // Raiders black
      'LAC': '#0080C6',  // Chargers blue
      'DEN': '#FB4F14',  // Broncos orange
      'PIT': '#FFB612',  // Steelers gold
      'CLE': '#311D00',  // Browns brown
      'CIN': '#FB4F14',  // Bengals orange
      'BAL': '#241773',  // Ravens purple
      'TEN': '#0C2340',  // Titans navy
      'IND': '#002C5F',  // Colts blue
      'HOU': '#03202F',  // Texans navy
      'JAX': '#101820',  // Jaguars black
      'WAS': '#5A1414',  // Commanders burgundy
      'NYG': '#0B2265',  // Giants blue
      'PHI': '#004C54',  // Eagles green
      'SEA': '#002244',  // Seahawks navy
      'ARI': '#97233F',  // Cardinals red
      'ATL': '#A71930',  // Falcons red
      'CAR': '#0085CA',  // Panthers blue
      'NO': '#101820',   // Saints black
      'DET': '#0076B6'   // Lions blue
    };
    return teamColors[teamId] || '#4A5568'; // Default gray
  };

  // Load the whole season whenever the team changes
  useEffect(() => {
    loadSeasonData();
  }, [selectedTeam]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadSeasonData = async () => {
    setLoading(true);
    setError(null);
    setDataNotice(null);

    try {
      const result = await NFLDataService.getTeamSeasonData(selectedTeam);

      if (result.success) {
        setWeeks(result.weeks);
        setSeason(result.season);

        // Only surface a notice when the data isn't the real, current dataset
        // (e.g. build-time generation failed and we're on cached/fallback data).
        if (result.notice && result.dataType && result.dataType !== 'real') {
          console.warn('Data Notice:', result.notice);
          setDataNotice(result.notice);
        }
      } else {
        setWeeks([]);
        setError(result.error || 'Failed to load data');
      }
    } catch (err) {
      setError('An unexpected error occurred');
      console.error('Error loading target share data:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleTeamChange = (teamId) => {
    setSelectedTeam(teamId);
    setTeamDropdownOpen(false);
  };

  const selectedTeamData = getTeamById(selectedTeam);

  // Season totals: the team's top 5 by total targets, each with a fixed color,
  // and everyone else rolled into "Other players".
  const { totalTargets, players: seasonPlayers } = NFLDataService.summarizeSeason(weeks);
  const palette = getPlayerPalette(selectedTeam);
  const topPlayers = seasonPlayers.slice(0, TOP_N).map((player, index) => ({
    ...player,
    color: palette[index],
    targetShare: toShare(player.targets, totalTargets)
  }));
  const otherTargets = totalTargets - topPlayers.reduce((sum, p) => sum + p.targets, 0);
  const breakdown = [
    ...topPlayers,
    ...(otherTargets > 0
      ? [{ name: 'Other players', position: 'OTHER', targets: otherTargets, color: OTHER_COLOR, targetShare: toShare(otherTargets, totalTargets) }]
      : [])
  ];

  // Weekly trend: one line per top-5 player. The data file only keeps each
  // week's top 5, so a week where a player fell outside it is a gap, not a zero.
  const trendChartData = {
    labels: weeks.map(({ week }) => `Wk ${week}`),
    datasets: topPlayers.map(player => ({
      label: player.name,
      data: weeks.map(({ players }) => {
        const match = players.find(p => p.name === player.name);
        return match ? parseFloat(match.targetShare) : null;
      }),
      borderColor: player.color,
      backgroundColor: player.color,
      pointBorderColor: '#E5E7EB',
      borderWidth: 2,
      pointRadius: 4,
      pointHoverRadius: 6,
      tension: 0.25,
      spanGaps: false
    }))
  };

  const trendChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    scales: {
      x: {
        ticks: { color: '#9CA3AF' },
        grid: { color: 'rgba(75, 85, 99, 0.3)' }
      },
      y: {
        beginAtZero: true,
        ticks: { color: '#9CA3AF', callback: (value) => `${value}%` },
        grid: { color: 'rgba(75, 85, 99, 0.3)' }
      }
    },
    plugins: {
      legend: { position: 'bottom', labels: legendLabels },
      tooltip: {
        ...tooltipStyle,
        callbacks: {
          label: (context) => context.parsed.y === null
            ? `${context.dataset.label}: outside top 5`
            : `${context.dataset.label}: ${context.parsed.y}%`
        }
      }
    }
  };

  const pieChartData = {
    labels: breakdown.map(p => (p.position === 'OTHER' ? 'Other players' : `${p.name} (${p.position})`)),
    datasets: [{
      label: 'Season target share %',
      data: breakdown.map(p => p.targetShare),
      backgroundColor: breakdown.map(p => p.color),
      borderColor: '#374151',
      borderWidth: 2,
      hoverOffset: 8
    }]
  };

  const pieChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { position: 'right', labels: { ...legendLabels, font: { size: 12 }, padding: 20 } },
      tooltip: {
        ...tooltipStyle,
        callbacks: {
          label: (context) => `${context.label}: ${context.parsed}% of season targets`
        }
      }
    },
    animation: { animateRotate: true, animateScale: true, duration: 1000 }
  };

  const weekRange = weeks.length > 0 ? `weeks ${weeks[0].week}–${weeks[weeks.length - 1].week}` : null;

  return (
    <div className="relative overflow-hidden min-h-screen bg-gray-900 py-16 pt-24">
      {/* Background Effects */}
      <div className="absolute inset-0 bg-linear-to-br from-blue-900/10 via-gray-900 to-green-900/10"></div>

      {/* Animated background particles */}
      <div className="absolute inset-0">
        {[...Array(30)].map((_, i) => (
          <div
            key={i}
            className="particle"
            style={{
              left: `${Math.random() * 100}%`,
              top: `${Math.random() * 100}%`,
              animationDelay: `${Math.random() * 3}s`,
              animationDuration: `${2 + Math.random() * 2}s`,
            }}
          />
        ))}
      </div>

      <div className="relative z-10 max-w-[1400px] mx-auto px-6 sm:px-8 lg:px-12">
        {/* Header */}
        <div className="text-center mb-16">
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold text-white mb-6">
            <span role="img" aria-label="football">🏈</span> NFL Target Share Analyzer
          </h1>

          {/* Season Indicator */}
          {season && (
            <div className="mb-6">
              <span className="inline-block px-6 py-3 bg-blue-600 text-white rounded-full text-lg font-semibold shadow-lg">
                {season} Season Data
              </span>
            </div>
          )}

          {/* Data Notice */}
          {dataNotice && (
            <div className="mb-6 max-w-3xl mx-auto">
              <div className="px-6 py-4 bg-yellow-100 border border-yellow-400 text-yellow-800 rounded-xl shadow-xs">
                <p className="text-sm font-medium">
                  <span role="img" aria-label="calendar">📅</span> {dataNotice}
                </p>
              </div>
            </div>
          )}

          <div className="h-1 w-32 bg-linear-to-r from-blue-500 to-green-400 mx-auto mb-8"></div>
          <p className="text-gray-300 text-xl max-w-3xl mx-auto leading-relaxed">
            Interactive visualization of how each team spreads its targets across pass-catchers, week by week and for the season.
            Perfect for fantasy football analysis and NFL insights.
          </p>
        </div>

        {/* Controls */}
        <div className="flex flex-col sm:flex-row gap-6 justify-center mb-12">
          {/* Team Selector */}
          <div className="relative" style={{ zIndex: 999999 }}>
            <button
              onClick={() => setTeamDropdownOpen(!teamDropdownOpen)}
              className="flex items-center gap-3 px-8 py-4 bg-gray-800 text-white rounded-xl border border-gray-700 hover:border-blue-500 transition-all duration-200 min-w-[280px] justify-between shadow-lg hover:shadow-xl"
            >
              <div className="flex items-center gap-3">
                {selectedTeamData && (
                  <img
                    src={selectedTeamData.logo}
                    alt={selectedTeamData.name}
                    className="w-6 h-6"
                  />
                )}
                <span className="font-medium">
                  {selectedTeamData?.name || 'Select Team'}
                </span>
              </div>
              <ChevronDownIcon className={`w-5 h-5 transition-transform duration-200 ${teamDropdownOpen ? 'rotate-180' : ''}`} />
            </button>

            {teamDropdownOpen && (
              <div className="absolute top-full left-0 right-0 mt-3 bg-gray-800 border border-gray-700 rounded-xl shadow-2xl max-h-64 overflow-y-auto"
                style={{ zIndex: 999999 }}>
                {nflTeams.map((team) => (
                  <button
                    key={team.id}
                    onClick={() => handleTeamChange(team.id)}
                    className="flex items-center gap-3 w-full px-6 py-4 text-left hover:bg-gray-700 text-gray-100 hover:text-white transition-colors duration-200 first:rounded-t-xl last:rounded-b-xl"
                  >
                    <img src={team.logo} alt={team.name} className="w-6 h-6" />
                    <span className="text-gray-100 hover:text-white font-medium">{team.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Refresh Button */}
          <button
            onClick={loadSeasonData}
            disabled={loading}
            className="flex items-center gap-3 px-8 py-4 bg-linear-to-r from-blue-500 to-green-400 text-white rounded-xl font-medium hover:from-blue-600 hover:to-green-500 transition-all duration-200 hover:scale-105 disabled:opacity-50 disabled:scale-100 shadow-lg hover:shadow-xl"
          >
            <ArrowPathIcon className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Loading...' : 'Refresh'}
          </button>
        </div>

        {/* Main Content */}
        <div className="bg-gray-800 rounded-xl p-10 shadow-2xl border border-gray-700">
          {loading && (
            <div className="flex items-center justify-center py-16">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500"></div>
            </div>
          )}

          {error && (
            <div className="text-center py-16">
              <div className="text-red-400 text-lg mb-4"><span role="img" aria-label="warning">⚠️</span> {error}</div>
              <button
                onClick={loadSeasonData}
                className="px-6 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors duration-200"
              >
                Try Again
              </button>
            </div>
          )}

          {!loading && !error && topPlayers.length > 0 && (
            <div className="space-y-12">
              {/* Weekly trend (main chart) */}
              <div className="bg-gray-700 rounded-xl p-6 border border-gray-600">
                <h3 className="text-xl font-bold text-white mb-1 text-center">Target Share by Week</h3>
                <p className="text-gray-400 text-xs text-center mb-6 max-w-xl mx-auto">
                  The team&apos;s top 5 pass-catchers by season targets. Each point is that player&apos;s share of the team&apos;s targets that week. A gap means they were outside the team&apos;s top 5 that week.
                </p>
                <div className="h-96 relative">
                  <Line data={trendChartData} options={trendChartOptions} plugins={[lineGlow]} />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-12">
                {/* Season pie */}
                <div className="lg:col-span-2">
                  <div className="bg-gray-700 rounded-xl p-6 border border-gray-600 h-full">
                    <h3 className="text-xl font-bold text-white mb-1 text-center">Season Target Share</h3>
                    <p className="text-gray-400 text-xs text-center mb-6 max-w-md mx-auto">
                      Each slice is a pass-catcher&apos;s share of all team targets{weekRange ? ` in ${weekRange}` : ''}. &ldquo;Other players&rdquo; groups everyone outside the top 5.
                    </p>
                    <div className="h-96 relative">
                      <Pie data={pieChartData} options={pieChartOptions} />
                    </div>
                  </div>
                </div>

                {/* Stats Table */}
                <div className="lg:col-span-1">
                  <div className="bg-gray-700 rounded-xl p-6 border border-gray-600 h-full">
                    <h3 className="text-xl font-bold text-white mb-6">Season Breakdown</h3>
                    <div className="space-y-4">
                    {breakdown.map((player) => (
                      <div
                        key={player.name}
                        className="flex items-center justify-between p-4 bg-gray-600 rounded-xl hover:bg-gray-500 transition-all duration-200 border border-gray-500 hover:border-gray-400 hover:shadow-md"
                      >
                        <div className="flex items-center gap-4">
                          {/* Player Photo */}
                          <div className="relative">
                            {player.photo && player.photo.includes('espncdn.com') && !player.photo.includes('default.png') ? (
                              <img
                                src={player.photo}
                                alt={player.name}
                                className="w-8 h-8 rounded-full border border-gray-400 object-cover"
                                onError={(e) => {
                                  // Fallback to team-colored avatar with initials
                                  e.target.style.display = 'none';
                                  e.target.nextSibling.style.display = 'flex';
                                }}
                              />
                            ) : null}
                            <div
                              className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold border border-gray-400"
                              style={{
                                backgroundColor: player.position === 'OTHER' ? '#4B5563' : getTeamColor(selectedTeam),
                                color: 'white',
                                display: player.photo && player.photo.includes('espncdn.com') && !player.photo.includes('default.png') ? 'none' : 'flex'
                              }}
                            >
                              {player.position === 'OTHER' ? '∑' : player.name.split(' ').map(n => n[0]).join('')}
                            </div>
                            {/* Position Badge (skip for the aggregate "Other" slice) */}
                            {player.position !== 'OTHER' && (
                              <div className="absolute -bottom-0.5 -right-0.5 bg-blue-600 text-white text-xs px-1 py-0.5 rounded-full font-medium text-xs leading-none">
                                {player.position}
                              </div>
                            )}
                          </div>

                          {/* Color Indicator (matches the line and the pie slice) */}
                          <div
                            className="w-3 h-3 rounded-full border border-gray-400"
                            style={{ backgroundColor: player.color }}
                          ></div>

                          {/* Player Info */}
                          <div>
                            <div className="text-white font-medium text-sm">{player.name}</div>
                            {player.position === 'OTHER' ? (
                              <div className="text-gray-400 text-xs">Remaining team targets</div>
                            ) : (
                              <div className="text-gray-400 text-xs">Top 5 in {player.weeksInTop5} of {weeks.length} weeks</div>
                            )}
                          </div>
                        </div>

                        {/* Stats */}
                        <div className="text-right">
                          <div className="text-white font-bold text-lg">{player.targetShare}%</div>
                          <div className="text-gray-400 text-xs">{player.targets} targets</div>
                        </div>
                      </div>
                    ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Info Section */}
        <div className="mt-12 text-center">
          <div className="bg-gray-800 rounded-lg p-6 inline-block">
            <p className="text-gray-300 text-sm">
              <span role="img" aria-label="calendar">🗓️</span> {season ? `${season} season` : 'Season'} target data{weekRange ? ` (${weekRange})` : ''}<br />
              <span role="img" aria-label="chart">📊</span> Showing target share percentages for wide receivers, tight ends, and running backs<br />
              <span role="img" aria-label="info">ℹ️</span> Season totals count a player&apos;s targets only in weeks they made the team&apos;s top 5<br />
              <span role="img" aria-label="lightning">⚡</span> Built with React, Chart.js, and FantasyPros data
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default NFLTargetShare;
