// Script-side mirror of src/lib/match-selection/elo.ts (issue #234). Plain
// `node` can't import a .ts file, so scripts/seed-season-ratings.mjs uses this
// copy; scripts/lib/parity.test.ts asserts the two agree. rollSeason lives
// only here, since only the seed script needs it.

export const K = 20;
export const HOME_ADVANTAGE = 60;
export const START_RATING = 1500;
export const REGRESSION = 0.2;

export function expectedHome(home, away) {
  return 1 / (1 + 10 ** (-(home - away + HOME_ADVANTAGE) / 400));
}

export function updateElo(home, away, homeGoals, awayGoals) {
  const score = homeGoals > awayGoals ? 1 : homeGoals === awayGoals ? 0.5 : 0;
  const margin = Math.abs(homeGoals - awayGoals);
  const delta =
    K * (1 + Math.log1p(margin)) * (score - expectedHome(home, away));
  return { home: home + delta, away: away - delta };
}

export function foldRatings(start, results) {
  const ratings = { ...start };
  const ordered = [...results].sort(
    (a, b) =>
      Date.parse(a.kickoffTime) - Date.parse(b.kickoffTime) ||
      Number(a.providerMatchId) - Number(b.providerMatchId),
  );
  for (const m of ordered) {
    for (const id of [m.homeId, m.awayId]) {
      if (!(id in ratings))
        throw new Error(`foldRatings: no start rating for team ${id}`);
    }
    const next = updateElo(
      ratings[m.homeId],
      ratings[m.awayId],
      m.homeGoals,
      m.awayGoals,
    );
    ratings[m.homeId] = next.home;
    ratings[m.awayId] = next.away;
  }
  return ratings;
}

// Season boundary: regress every rated club 20% towards 1500, then start each
// promoted club (in nextSeasonClubIds, unrated) at the mean of the regressed
// relegated clubs (rated, not in nextSeasonClubIds). Returns a new map holding
// exactly nextSeasonClubIds. In a PL-only warm-up the mean is always 1500, so
// "towards 1500" and "towards the league mean" are the same (issue #234 D2).
/**
 * @param {Record<string, number>} ratings
 * @param {string[]} nextSeasonClubIds
 * @returns {Record<string, number>}
 */
export function rollSeason(ratings, nextSeasonClubIds) {
  /** @type {Record<string, number>} */
  const regressed = {};
  for (const [id, r] of Object.entries(ratings)) {
    regressed[id] = r + REGRESSION * (START_RATING - r);
  }
  const staying = new Set(nextSeasonClubIds);
  const relegated = Object.keys(regressed).filter((id) => !staying.has(id));
  const promoted = nextSeasonClubIds.filter((id) => !(id in regressed));
  if (promoted.length > 0 && relegated.length === 0) {
    throw new Error(
      `rollSeason: ${promoted.length} promoted club(s) but none relegated`,
    );
  }
  const relegatedMean =
    relegated.reduce((s, id) => s + regressed[id], 0) / relegated.length;
  /** @type {Record<string, number>} */
  const out = {};
  for (const id of nextSeasonClubIds) {
    out[id] = id in regressed ? regressed[id] : relegatedMean;
  }
  return out;
}
