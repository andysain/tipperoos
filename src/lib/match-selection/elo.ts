// Club strength (Elo) for the Headline v5 method -- docs/adr/0014-headline-by-stakes-and-closeness.md
// D4, issue #234. Pure: no I/O. The per-match update matches the research
// model (research/headline-match/model.py:241-243). Mirrored for plain-node
// scripts in scripts/lib/elo.mjs; scripts/lib/parity.test.ts keeps them equal.

export const K = 20;
export const HOME_ADVANTAGE = 60;

export interface EloResult {
  homeId: string;
  awayId: string;
  homeGoals: number;
  awayGoals: number;
  kickoffTime: string; // ISO 8601, as football-data and Supabase both return it
  providerMatchId: string;
}

export function expectedHome(home: number, away: number): number {
  return 1 / (1 + 10 ** (-(home - away + HOME_ADVANTAGE) / 400));
}

export function updateElo(
  home: number,
  away: number,
  homeGoals: number,
  awayGoals: number,
): { home: number; away: number } {
  const score = homeGoals > awayGoals ? 1 : homeGoals === awayGoals ? 0.5 : 0;
  const margin = Math.abs(homeGoals - awayGoals);
  const delta =
    K * (1 + Math.log1p(margin)) * (score - expectedHome(home, away));
  return { home: home + delta, away: away - delta };
}

// Oldest result first; a kickoff tie breaks on the numeric provider id (the
// same tiebreak as rules.ts). A team missing from `start` throws: it means
// seeding went wrong, and a silent 1500 would skew every closeness score.
export function foldRatings(
  start: Readonly<Record<string, number>>,
  results: readonly EloResult[],
): Record<string, number> {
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
