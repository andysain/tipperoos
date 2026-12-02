import { describe, expect, it } from "vitest";
import { expectedHome, foldRatings, updateElo, type EloResult } from "./elo";

// Golden values hand-worked from ADR 0014 D4 / issue #234:
//   expectedHome = 1 / (1 + 10^(-(home - away + 60) / 400))
//   delta = 20 * (1 + ln(1 + |margin|)) * (score - expectedHome)
// Rounded to 2 dp so they count as literal assertions for the critical-module
// guard (toBeCloseTo doesn't).
const r2 = (x: number) => Math.round(x * 100) / 100;

describe("expectedHome", () => {
  it("level clubs: home advantage alone, 1/(1+10^-0.15)", () => {
    expect(Math.round(expectedHome(1500, 1500) * 10000) / 10000).toBe(0.5855);
  });

  it("a 100-point stronger home side", () => {
    expect(Math.round(expectedHome(1600, 1500) * 10000) / 10000).toBe(0.7153);
  });
});

describe("updateElo", () => {
  it("1500 v 1500 draw: K x 1 x (0.5 - 0.5855)", () => {
    const next = updateElo(1500, 1500, 1, 1);
    expect(r2(next.home)).toBe(1498.29);
    expect(r2(next.away)).toBe(1501.71);
  });

  it("1500 v 1500 4-0 home win: multiplier 1 + ln 5", () => {
    const next = updateElo(1500, 1500, 4, 0);
    expect(r2(next.home)).toBe(1521.63);
    expect(r2(next.away)).toBe(1478.37);
  });

  it("1500 v 1500 0-1 away win: multiplier 1 + ln 2", () => {
    const next = updateElo(1500, 1500, 0, 1);
    expect(r2(next.home)).toBe(1480.17);
    expect(r2(next.away)).toBe(1519.83);
  });

  it("an underdog home draw (1400 v 1600) gains", () => {
    const next = updateElo(1400, 1600, 2, 2);
    expect(r2(next.home)).toBe(1403.82);
    expect(r2(next.away)).toBe(1596.18);
  });
});

describe("foldRatings", () => {
  const start = { A: 1500, B: 1500, C: 1500 };
  // Same kickoff: the providerMatchId tiebreak is numeric, so "9" runs before
  // "10" (a string sort would put "10" first and give different ratings).
  const sameKickoff: EloResult[] = [
    {
      homeId: "B",
      awayId: "C",
      homeGoals: 1,
      awayGoals: 0,
      kickoffTime: "2025-08-16T14:00:00Z",
      providerMatchId: "10",
    },
    {
      homeId: "A",
      awayId: "B",
      homeGoals: 2,
      awayGoals: 0,
      kickoffTime: "2025-08-16T14:00:00Z",
      providerMatchId: "9",
    },
  ];

  it("breaks a kickoff tie by Number(providerMatchId)", () => {
    const out = foldRatings(start, sameKickoff);
    expect(r2(out.A)).toBe(1517.4);
    expect(r2(out.B)).toBe(1497.47);
    expect(r2(out.C)).toBe(1485.13);
  });

  it("orders by kickoff first, whatever the input order", () => {
    const later = { ...sameKickoff[1], kickoffTime: "2025-08-17T14:00:00Z" };
    const out = foldRatings(start, [later, sameKickoff[0]]);
    // B v C (16th) then A v B (17th): the "10 first" order.
    expect(r2(out.A)).toBe(1518.23);
    expect(r2(out.B)).toBe(1495.81);
    expect(r2(out.C)).toBe(1485.96);
  });

  it("is zero-sum and never mutates its inputs", () => {
    const input = [...sameKickoff];
    const out = foldRatings(start, input);
    expect(r2(out.A + out.B + out.C)).toBe(4500);
    expect(start).toEqual({ A: 1500, B: 1500, C: 1500 });
    expect(input[0].providerMatchId).toBe("10");
  });

  it("any input order gives the same ratings (invariant)", () => {
    const mixed: EloResult[] = [
      ...sameKickoff,
      {
        ...sameKickoff[0],
        providerMatchId: "3",
        kickoffTime: "2025-08-10T11:30:00Z",
        homeId: "C",
        awayId: "A",
        homeGoals: 2,
      },
      {
        ...sameKickoff[1],
        providerMatchId: "20",
        kickoffTime: "2025-08-23T16:30:00Z",
        awayGoals: 4,
      },
    ];
    const expected = foldRatings(start, mixed);
    for (const order of [
      [3, 2, 1, 0],
      [1, 3, 0, 2],
      [2, 0, 3, 1],
    ]) {
      expect(
        foldRatings(
          start,
          order.map((i) => mixed[i]),
        ),
      ).toEqual(expected);
    }
  });

  it("no results returns an equal copy", () => {
    const out = foldRatings(start, []);
    expect(out).toEqual(start);
    expect(out).not.toBe(start);
  });

  it("throws on a team missing from the start ratings", () => {
    expect(() =>
      foldRatings(start, [{ ...sameKickoff[0], awayId: "Z" }]),
    ).toThrow(/Z/);
  });
});
