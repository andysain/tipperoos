/**
 * When round N+1's Tipped Matches may be selected (issue #232, ADR 0014
 * D5, amending ADR 0006 "When selection runs"). Pure: the caller supplies
 * round N's fixtures, round N+1's first kickoff and `now`.
 *
 * Ready when either holds, whichever comes first:
 * - every round-N fixture kicking off before round N+1's first kickoff is
 *   `completed` or `postponed` -- a fixture rearranged past that point
 *   keeps its old matchday and would otherwise stall selection for weeks;
 * - `now` is within 48h of round N+1's first kickoff -- so an `AWARDED`
 *   match (mapped to `scheduled`, never completes) or a Monday game before
 *   a Tuesday round can't cut notice to nothing.
 *
 * `nextRoundFirstKickoff` must come from round N+1's *pickable* fixtures
 * (#232 D1): an already-played brought-forward fixture would put it in the
 * past and fire the fallback before round N is even played. Null (nothing
 * pickable, or end of season) is never ready.
 */
export const SELECTION_FALLBACK_MS = 48 * 60 * 60 * 1000;

export interface RoundFixture {
  status: string;
  kickoffTime: Date;
}

export function isRoundReadyForSelection({
  roundFixtures,
  nextRoundFirstKickoff,
  now,
}: {
  roundFixtures: readonly RoundFixture[];
  nextRoundFirstKickoff: Date | null;
  now: Date;
}): boolean {
  if (nextRoundFirstKickoff === null) return false;
  const cutoff = nextRoundFirstKickoff.getTime();
  if (now.getTime() >= cutoff - SELECTION_FALLBACK_MS) return true;
  return roundFixtures
    .filter((f) => f.kickoffTime.getTime() < cutoff)
    .every((f) => f.status === "completed" || f.status === "postponed");
}
