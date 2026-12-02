import { describe, expect, it } from "vitest";
import {
  remainingFixtures,
  seedFor,
  simulateSeason,
  type SimClub,
  type SimFixture,
} from "./simulate";

// Invariants, not golden values (issue #235): any change in the order of
// random draws moves every number, so these assert properties that hold for
// every seed. Floats are rounded before toBe so the critical-module guard
// counts them (toBeCloseTo doesn't).
const r9 = (x: number) => Math.round(x * 1e9) / 1e9;

// 20 clubs t1..t20: points step down by `gap` from the top, equal ratings
// unless overridden, so the table order is the only thing separating them.
function league(
  gap: number,
  overrides: Record<string, Partial<SimClub>> = {},
): SimClub[] {
  return Array.from({ length: 20 }, (_, i) => {
    const teamId = `t${i + 1}`;
    return {
      teamId,
      points: 60 - i * gap,
      goalDifference: 20 - 2 * i,
      rating: 1500,
      ...overrides[teamId],
    };
  });
}

// `rounds` rounds of fixtures: t1 v t2, t3 v t4, ... rotated each round.
function rounds(n: number): SimFixture[] {
  const ids = Array.from({ length: 20 }, (_, i) => `t${i + 1}`);
  const out: SimFixture[] = [];
  for (let r = 0; r < n; r++) {
    const order = [
      ids[0],
      ...ids.slice(1).map((_, i) => ids[1 + ((i + r) % 19)]),
    ];
    for (let k = 0; k < 10; k++) {
      out.push({ id: `r${r}m${k}`, homeId: order[k], awayId: order[19 - k] });
    }
  }
  return out;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("simulateSeason: prize chances", () => {
  const result = simulateSeason({
    clubs: league(1),
    remaining: rounds(6),
    seed: seedFor("season-1", 20),
  });
  const chances = Object.values(result.chances);

  it("title chances sum to 1, top four to 4, relegation to 3", () => {
    expect(r9(sum(chances.map((c) => c.title)))).toBe(1);
    expect(r9(sum(chances.map((c) => c.topFour)))).toBe(4);
    expect(r9(sum(chances.map((c) => c.relegation)))).toBe(3);
  });

  it("returns stakes for every remaining fixture and prize", () => {
    expect(Object.keys(result.fixtures).length).toBe(60);
    for (const prizes of Object.values(result.fixtures)) {
      expect(Object.keys(prizes).sort()).toEqual([
        "relegation",
        "title",
        "topFour",
      ]);
    }
  });
});

describe("simulateSeason: a mathematically decided title", () => {
  // t1 is 30 clear with 2 rounds (6 points) left: nothing can move the title.
  const result = simulateSeason({
    clubs: league(1, { t1: { points: 100 } }),
    remaining: rounds(2),
    seed: seedFor("season-1", 37),
  });

  it("the leader's title chance is exactly 1", () => {
    expect(result.chances.t1.title).toBe(1);
    expect(result.chances.t2.title).toBe(0);
  });

  it("every fixture has 0 title swing, range, floors and contest", () => {
    const title = Object.values(result.fixtures).map((f) => f.title);
    expect(sum(title.map((t) => t.swing))).toBe(0);
    expect(sum(title.map((t) => t.range))).toBe(0);
    expect(sum(title.map((t) => t.swingFloor + t.rangeFloor))).toBe(0);
    expect(sum(title.map((t) => Math.abs(t.contest)))).toBe(0);
  });
});

describe("simulateSeason: seeding", () => {
  const input = { clubs: league(1), remaining: rounds(4) };

  it("the same seed gives the same output", () => {
    const seed = seedFor("season-1", 12);
    expect(simulateSeason({ ...input, seed })).toEqual(
      simulateSeason({ ...input, seed }),
    );
  });

  it("a different seed gives different output", () => {
    expect(
      simulateSeason({ ...input, seed: seedFor("season-1", 12) }),
    ).not.toEqual(simulateSeason({ ...input, seed: seedFor("season-1", 13) }));
  });

  it("the seed depends on both the season and the gameweek", () => {
    expect(seedFor("season-1", 12)).toBe(seedFor("season-1", 12));
    expect(seedFor("season-1", 12)).not.toBe(seedFor("season-2", 12));
    expect(seedFor("season-1", 12)).not.toBe(seedFor("season-1", 13));
    expect(Number.isInteger(seedFor("season-1", 12))).toBe(true);
  });
});

describe("simulateSeason: stakes", () => {
  // t1 and t2 level on points and goal difference, the rest well behind.
  const clubs = league(2, {
    t2: { points: 60, goalDifference: 20 },
  });
  const remaining: SimFixture[] = [
    { id: "top", homeId: "t1", awayId: "t2" },
    { id: "mismatch", homeId: "t1", awayId: "t20" },
    ...rounds(3),
  ];
  const result = simulateSeason({ clubs, remaining, seed: seedFor("s", 30) });
  const net = (id: string) =>
    result.fixtures[id].title.swing - result.fixtures[id].title.swingFloor;

  it("1st v 2nd level on points has more title swing than 1st v 20th", () => {
    expect(net("top")).toBeGreaterThan(net("mismatch"));
    expect(net("top")).toBeGreaterThan(0);
  });

  it("the two clubs racing each other show a positive title contest", () => {
    expect(result.fixtures.top.title.contest).toBeGreaterThan(0);
    expect(result.fixtures.top.title.range).toBeGreaterThan(
      result.fixtures.top.title.rangeFloor,
    );
  });
});

describe("simulateSeason: input validation", () => {
  it("throws on a fixture with a club missing from the table", () => {
    expect(() =>
      simulateSeason({
        clubs: league(1),
        remaining: [{ id: "x", homeId: "t1", awayId: "nobody" }],
        seed: 1,
      }),
    ).toThrow(/nobody/);
  });
});

describe("remainingFixtures", () => {
  it("postponed fixtures count as still to be played; completed don't", () => {
    const matches = [
      { id: "a", homeId: "t1", awayId: "t2", status: "scheduled" as const },
      { id: "b", homeId: "t3", awayId: "t4", status: "postponed" as const },
      { id: "c", homeId: "t5", awayId: "t6", status: "completed" as const },
    ];
    const left = remainingFixtures(matches);
    expect(left.length).toBe(2);
    expect(left.map((f) => f.id)).toEqual(["a", "b"]);
  });

  it("a postponed fixture keeps a chasing club in the title race", () => {
    // t2 is 3 behind with only a postponed game left: it can still draw level.
    const clubs = league(1, {
      t1: { points: 90, goalDifference: 10 },
      t2: { points: 87, goalDifference: 40 },
    });
    const postponed = remainingFixtures([
      { id: "p", homeId: "t2", awayId: "t3", status: "postponed" as const },
    ]);
    const withIt = simulateSeason({ clubs, remaining: postponed, seed: 5 });
    const without = simulateSeason({ clubs, remaining: [], seed: 5 });
    expect(withIt.chances.t2.title).toBeGreaterThan(0);
    expect(without.chances.t2.title).toBe(0);
  });
});
