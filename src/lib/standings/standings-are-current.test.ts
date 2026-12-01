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
});
