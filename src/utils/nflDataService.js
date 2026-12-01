// NFL Data Service for loading and summarizing target share data

export class NFLDataService {
  // Every available week's pass-catchers for one team, plus file metadata.
  // Each week holds that team's top 5 players and an aggregate "OTHER" entry.
  static async getTeamSeasonData(teamId) {
    try {
      const response = await fetch('/nfl-data.json');

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const result = await response.json();

      if (!result.success) {
        throw new Error(result.error || 'Static data indicates failure');
      }

      const team = teamId.toUpperCase();
      const weekNumbers = result.availableWeeks || Object.keys(result.weeks || {}).map(Number);
      const weeks = weekNumbers
        .map(week => ({ week, players: result.weeks?.[week]?.[team] || [] }))
        .filter(({ players }) => players.length > 0);

      if (weeks.length === 0) {
        throw new Error(`No data available for team ${teamId}`);
      }

      return {
        success: true,
        weeks,
        season: result.season,
        notice: result.notice,
        dataType: result.dataType
      };
    } catch (error) {
      console.error('Error fetching team season data:', error);
      return { success: false, error: error.message, weeks: [] };
    }
  }

  // Season totals per player, most targets first.
  // A player's total only counts weeks they made the top 5; in other weeks
  // their targets sit inside that week's "OTHER" entry.
  static summarizeSeason(weeks) {
    const byName = new Map();
    let totalTargets = 0;

    weeks.forEach(({ players }) => {
      players.forEach(player => {
        totalTargets += player.targets || 0;
        if (player.position === 'OTHER') return;

        const entry = byName.get(player.name) || { ...player, targets: 0, weeksInTop5: 0 };
        // Later weeks overwrite photo/number so the newest details win
        byName.set(player.name, {
          ...entry,
          ...player,
          targets: entry.targets + (player.targets || 0),
          weeksInTop5: entry.weeksInTop5 + 1
        });
      });
    });

    const players = [...byName.values()].sort((a, b) => b.targets - a.targets);
    return { totalTargets, players };
  }
}

export default NFLDataService;
