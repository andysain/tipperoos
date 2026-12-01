import { describe, expect, it } from "vitest";
import { standingsAreCurrent } from "./standings-are-current";

// Every completed match adds one game played to each of two clubs, so a
// table that includes every completed result has Σ played >= 2 × completed
// (issue #233 D1).
function table(...played: number[]) {
  return played.map((p) => ({ played: p }));
}

describe("standingsAreCurrent", () => {
  it("is current when the table has exactly caught up with completed results", () => {
    expect(standingsAreCurrent(table(3, 3, 2, 2), 5)).toBe(true);
  });

  it("is not current when the table is one match behind", () => {
    expect(standingsAreCurrent(table(3, 3, 2, 0), 5)).toBe(false);
  });

  it("is current when the table is ahead (an awarded match or a result the sync missed)", () => {
    expect(standingsAreCurrent(table(3, 3, 3, 3), 5)).toBe(true);
  });

  it("is current for an empty table before any result is completed", () => {
    expect(standingsAreCurrent([], 0)).toBe(true);
  });

  it("is not current for an empty table once a result is completed", () => {
    expect(standingsAreCurrent([], 1)).toBe(false);
  });

  // Boundary sweep, the same shape as voided.test.ts: over completed counts
  // 0..20, a table whose games played sum to N is current for exactly
  // floor(N / 2) + 1 of them -- every count up to and including N / 2.
  function currentCompletedCounts(playedTotal: number): number {
    const rows = [{ played: playedTotal }];
    return Array.from({ length: 21 }, (_, count) => count).filter((count) =>
      standingsAreCurrent(rows, count),
    ).length;
  }

  it("is current for every completed count up to half the games played, and none above", () => {
    expect(currentCompletedCounts(0)).toBe(1);
    expect(currentCompletedCounts(2)).toBe(2);
    expect(currentCompletedCounts(9)).toBe(5);
    expect(currentCompletedCounts(10)).toBe(6);
    expect(currentCompletedCounts(38)).toBe(20);
    expect(currentCompletedCounts(40)).toBe(21);
  });
});
