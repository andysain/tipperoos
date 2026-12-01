import { describe, expect, it } from "vitest";
import type { PickBoardSlot } from "@/app/_lib/pick-board-access";
import { awaitsNextGameweek } from "./awaiting-next";

// Issue #232 D6: once every slot on the board is finished, the next
// gameweek isn't chosen until the round's last game -- the header says so.

function slot(
  status: "scheduled" | "completed" | "postponed",
  voided = false,
): PickBoardSlot {
  return {
    kind: "match",
    provenance: "top_matchup",
    voided,
    ownPick: null,
    points: null,
    match: {
      id: "m",
      kickoffUtcIso: "2026-12-06T15:00:00Z",
      status,
      home: null,
      away: null,
      homeScore: null,
      awayScore: null,
    },
  } as unknown as PickBoardSlot;
}
const skipped: PickBoardSlot = { kind: "skipped" };

describe("awaitsNextGameweek", () => {
  it("is true when both matches are finished", () => {
    expect(
      awaitsNextGameweek({
        number: 14,
        slots: [slot("completed"), slot("completed")],
      }),
    ).toBe(true);
  });

  it("counts voided and skipped slots as finished", () => {
    expect(
      awaitsNextGameweek({
        number: 14,
        slots: [slot("scheduled", true), skipped],
      }),
    ).toBe(true);
  });

  it("is false while a match is still open or being played", () => {
    expect(
      awaitsNextGameweek({
        number: 14,
        slots: [slot("completed"), slot("scheduled")],
      }),
    ).toBe(false);
  });

  it("is false in the season's last gameweek -- there is no next one", () => {
    expect(
      awaitsNextGameweek({
        number: 38,
        slots: [slot("completed"), slot("completed")],
      }),
    ).toBe(false);
  });
});
