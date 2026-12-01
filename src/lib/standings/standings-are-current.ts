/**
 * Whether team_standings includes every completed result -- the consistency
 * gate in ADR 0014 D4. It's needed because each sync cycle runs sync/matches
 * (which contains selection) before sync/standings (.github/workflows/sync.yml),
 * so the result that triggers selection isn't in the standings yet.
 *
 * `completedMatchCount` is this season's `matches` with status 'completed';
 * the caller runs that query.
 *
 * `>=`, not `===` (issue #233 D1): the gate exists to catch a table that lags
 * results, and a table that's ahead is never stale. An AWARDED match (mapped
 * to `scheduled`) or a result the 2-day sync window missed leaves the table
 * permanently ahead, and strict equality would then fail every cycle for the
 * rest of the season.
 */
export function standingsAreCurrent(
  rows: readonly { readonly played: number }[],
  completedMatchCount: number,
): boolean {
  const playedTotal = rows.reduce((sum, row) => sum + row.played, 0);
  return playedTotal >= 2 * completedMatchCount;
}
