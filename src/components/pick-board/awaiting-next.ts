import type { PickBoardGameweek } from "@/app/_lib/pick-board-access";
import { SEASON_GAMEWEEK_COUNT } from "@/lib/admin/health-signals";

/**
 * True when every slot on the board is finished (completed, voided or
 * skipped) and a later gameweek exists. `resolveCurrentGameweek` only
 * lands on a fully finished gameweek while the next one is unselected,
 * which since issue #232 waits for the end of the round (D6).
 */
export function awaitsNextGameweek(
  gameweek: Pick<PickBoardGameweek, "number" | "slots">,
): boolean {
  return (
    gameweek.number < SEASON_GAMEWEEK_COUNT &&
    gameweek.slots.every(
      (slot) =>
        slot.kind === "skipped" ||
        slot.voided ||
        slot.match.status === "completed",
    )
  );
}
