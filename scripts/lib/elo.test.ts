import { describe, expect, it } from "vitest";
import { rollSeason } from "./elo.mjs";

// Season boundary for scripts/seed-season-ratings.mjs (issue #234): regress
// every rated club 20% towards 1500, then start each promoted club at the
// mean of the regressed relegated clubs. Hand-worked values.
describe("rollSeason", () => {
  const ratings = { A: 1600, B: 1400, C: 1550, D: 1450 };

  it("regresses 20% towards 1500 and rates one promoted club at the relegated club's value", () => {
    const next = rollSeason(ratings, ["A", "B", "C", "E"]);
    expect(next).toEqual({ A: 1580, B: 1420, C: 1540, E: 1460 });
  });

  it("promoted clubs share the relegated clubs' mean", () => {
    const next = rollSeason(ratings, ["A", "B", "E", "F"]);
    expect(next.E).toBe(1500);
    expect(next.F).toBe(1500);
    expect(next.C).toBeUndefined();
  });

  it("keeps the total (both steps preserve the sum)", () => {
    const next = rollSeason(ratings, ["A", "B", "C", "E"]);
    expect(Object.values(next).reduce((s, r) => s + r, 0)).toBe(6000);
  });

  it("never mutates its input", () => {
    rollSeason(ratings, ["A", "B", "C", "E"]);
    expect(ratings).toEqual({ A: 1600, B: 1400, C: 1550, D: 1450 });
  });

  it("throws when a club is promoted but none was relegated", () => {
    expect(() => rollSeason(ratings, ["A", "B", "C", "D", "E"])).toThrow();
  });
});
