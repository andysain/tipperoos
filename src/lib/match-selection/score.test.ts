import { describe, expect, it } from "vitest";
import {
  CONSTANTS,
  METHOD_VERSION,
  closeness,
  compareRanked,
  derbyBonus,
  eloRanks,
  formBonus,
  formFromResults,
  interest,
  mismatch,
  quality,
  qualityPosition,
  rivalry,
  rotationPenalty,
  scoreCandidates,
  surpriseBonus,
  type ScoreClub,
} from "./score";
import type { PrizeStakes } from "./simulate";

// Golden values hand-worked from research/headline-match/headline.py:154-202
// and 295-306 (ADR 0014 D2; where D2's prose and the Python differ, the
// Python wins -- issue #235 decision log D1). Rounded to 4 dp so they count
// as literal assertions for the critical-module guard.
const r4 = (x: number) => Math.round(x * 10000) / 10000;

describe("constants", () => {
  it("carry the method version and the ADR 0014 D2 values", () => {
    expect(METHOD_VERSION).toBe("headline-v5");
    expect(CONSTANTS.K).toBe(50);
    expect(CONSTANTS.prizeValue.title).toBe(1);
    expect(CONSTANTS.prizeValue.relegation).toBe(0.8);
    expect(CONSTANTS.prizeValue.topFour).toBe(0.5);
  });

  it("contest cutoffs are 0.3 x research reference / zone weight (decision log D4)", () => {
    expect(CONSTANTS.contestCutoff.title).toBe(0.114);
    expect(CONSTANTS.contestCutoff.topFour).toBe(0.161);
    expect(CONSTANTS.contestCutoff.relegation).toBe(0.148);
  });
});

describe("eloRanks", () => {
  it("ranks by rating, highest first, averaging ties", () => {
    const ranks = eloRanks({ A: 1600, B: 1550, C: 1550, D: 1400 });
    expect(ranks.A).toBe(1);
    expect(ranks.B).toBe(2.5);
    expect(ranks.C).toBe(2.5);
    expect(ranks.D).toBe(4);
  });
});

describe("qualityPosition", () => {
  it("GW1 is last season's finish", () => {
    expect(qualityPosition(1, 3, 10, 7)).toBe(3);
  });

  it("a promoted club's prior is its Elo rank", () => {
    expect(qualityPosition(1, null, 10, 15)).toBe(15);
  });

  it("GW6 is half prior, half (live position + Elo rank)/2", () => {
    expect(qualityPosition(6, 4, 2, 6)).toBe(4);
  });

  it("from GW11 it is fully (live position + Elo rank)/2", () => {
    expect(qualityPosition(11, 1, 5, 3)).toBe(4);
    expect(qualityPosition(30, 1, 5, 3)).toBe(4);
  });
});

describe("closeness, quality and mismatch", () => {
  it("closeness = 1 - gap/12, floored at 0.25", () => {
    expect(r4(closeness(2, 4))).toBe(0.8333);
    expect(closeness(1, 15)).toBe(0.25);
    expect(closeness(5, 5)).toBe(1);
  });

  it("quality = -min(average position, 12)", () => {
    expect(quality(2, 4)).toBe(-3);
    expect(quality(15, 19)).toBe(-12);
  });

  it("mismatch = -3 x (1 - closeness)/0.75", () => {
    expect(mismatch(1)).toBe(0);
    expect(mismatch(0.25)).toBe(-3);
    expect(mismatch(0.75)).toBe(-1);
  });
});

describe("derbies and rivalry", () => {
  it("looks a derby up by provider team id in either orientation", () => {
    expect(derbyBonus("73", "57")).toBe(0.5); // Tottenham v Arsenal
    expect(derbyBonus("57", "73")).toBe(0.5);
    expect(derbyBonus("563", "73")).toBe(0.1); // West Ham v Tottenham
    expect(derbyBonus("349", "68")).toBe(0.25); // Ipswich v Norwich
    expect(derbyBonus("57", "64")).toBe(0);
  });

  it("rivalry = 1 + 0.5 x d/(1 + d)", () => {
    expect(rivalry(0)).toBe(1);
    expect(r4(rivalry(0.5))).toBe(1.1667);
    expect(r4(rivalry(0.25))).toBe(1.1);
    expect(r4(rivalry(0.1))).toBe(1.0455);
  });
});

describe("interest", () => {
  const stakes: Record<"title" | "topFour" | "relegation", PrizeStakes> = {
    // 0.5 x (0.10 - 0.02) + 0.25 x (0.30 - 0.10) = 0.09
    title: {
      swing: 0.1,
      swingFloor: 0.02,
      range: 0.3,
      rangeFloor: 0.1,
      contest: 0,
    },
    // swing below its floor counts 0; 0.25 x (0.20 - 0.04) = 0.04
    relegation: {
      swing: 0.01,
      swingFloor: 0.03,
      range: 0.2,
      rangeFloor: 0.04,
      contest: 0,
    },
    // 0.5 x 0.2 = 0.1
    topFour: { swing: 0.2, swingFloor: 0, range: 0, rangeFloor: 0, contest: 0 },
  };

  it("K x value x stake per prize, noise floors removed", () => {
    const i = interest(stakes, 1, 1);
    expect(r4(i.title)).toBe(4.5);
    expect(r4(i.relegation)).toBe(1.6);
    expect(r4(i.topFour)).toBe(2.5);
  });

  it("scales by rivalry and closeness", () => {
    const i = interest(stakes, 1.1, 0.5);
    expect(r4(i.title)).toBe(2.475);
    expect(r4(i.relegation)).toBe(0.88);
    expect(r4(i.topFour)).toBe(1.375);
  });
});

describe("formFromResults", () => {
  // T, oldest first: W, L, D, W, W -> most recent first W W D L W.
  const results = [
    {
      homeId: "T",
      awayId: "X",
      homeGoals: 2,
      awayGoals: 0,
      kickoffTime: "2026-08-16T14:00:00Z",
    },
    {
      homeId: "Y",
      awayId: "T",
      homeGoals: 3,
      awayGoals: 1,
      kickoffTime: "2026-08-23T14:00:00Z",
    },
    {
      homeId: "T",
      awayId: "Z",
      homeGoals: 1,
      awayGoals: 1,
      kickoffTime: "2026-08-30T14:00:00Z",
    },
    {
      homeId: "X",
      awayId: "T",
      homeGoals: 0,
      awayGoals: 2,
      kickoffTime: "2026-09-13T14:00:00Z",
    },
    // Out of order on purpose: sorting is by kickoff, not array position.
    {
      homeId: "Y",
      awayId: "X",
      homeGoals: 0,
      awayGoals: 1,
      kickoffTime: "2026-09-20T14:00:00Z",
    },
    {
      homeId: "T",
      awayId: "Y",
      homeGoals: 4,
      awayGoals: 0,
      kickoffTime: "2026-09-20T14:00:00Z",
    },
  ];

  it("win run, defeat run and points from the last 5", () => {
    const f = formFromResults(results, "T");
    expect(f.winRun).toBe(2);
    expect(f.lossRun).toBe(0);
    expect(f.points5).toBe(10);
    expect(f.games5).toBe(5);
  });

  it("a club on a losing run, with fewer than 5 games", () => {
    const f = formFromResults(results, "Y");
    expect(f.winRun).toBe(0);
    expect(f.lossRun).toBe(2);
    expect(f.points5).toBe(3);
    expect(f.games5).toBe(3);
  });
});

describe("formBonus", () => {
  const club = (
    eloRank: number,
    position: number,
    winRun: number,
    lossRun: number,
    points5: number,
    games5 = 5,
  ) => ({
    eloRank,
    position,
    form: { winRun, lossRun, points5, games5 },
  });

  it("slump: a top-6-rated club on 3+ defeats", () => {
    expect(formBonus(club(3, 12, 0, 3, 4))).toBe(1.5);
  });

  it("slump: a top-6-rated club on 3 points or fewer from 5", () => {
    expect(formBonus(club(3, 2, 0, 0, 3))).toBe(1.5);
  });

  it("no slump from points until a club has played 5 (one GW1 defeat isn't a run)", () => {
    expect(formBonus(club(3, 15, 0, 1, 0, 1))).toBe(0);
    expect(formBonus(club(3, 12, 0, 2, 1, 4))).toBe(0);
  });

  it("a defeat run still counts before 5 games", () => {
    expect(formBonus(club(3, 18, 0, 3, 0, 3))).toBe(1.5);
  });

  it("hot: a top-half club on 4+ wins or 13+ points", () => {
    expect(formBonus(club(7, 5, 4, 0, 12))).toBe(1);
    expect(formBonus(club(7, 5, 2, 0, 13))).toBe(1);
  });

  it("nothing for a bottom-half club, however hot", () => {
    expect(formBonus(club(7, 11, 5, 0, 15))).toBe(0);
  });

  it("a top-rated club in form is hot, not slumping", () => {
    expect(formBonus(club(6, 1, 5, 0, 15))).toBe(1);
  });
});

describe("surpriseBonus", () => {
  it("0.5 per place above Elo rank for a top-7 club from GW6, capped at 2", () => {
    expect(surpriseBonus(6, 3, 8)).toBe(2);
    expect(surpriseBonus(6, 5, 7)).toBe(1);
    expect(surpriseBonus(10, 4, 4.5)).toBe(0.25);
  });

  it("nothing before GW6, outside the top 7, or below Elo rank", () => {
    expect(surpriseBonus(5, 3, 8)).toBe(0);
    expect(surpriseBonus(10, 8, 15)).toBe(0);
    expect(surpriseBonus(10, 2, 1)).toBe(0);
  });
});

describe("rotationPenalty", () => {
  it("-1.5 per club per recent Headline, -1 per Headline beyond twice the fair share", () => {
    // Recent two: {C,D}, {A,E} -> A once, C once: -3.
    // Fair-share allowance at GW4 = 2 x 2 x 3/20 = 0.6.
    // A has 2 Headlines (1.4 over), C has 1 (0.4 over): -1.8.
    const earlier = [
      { homeId: "A", awayId: "B" },
      { homeId: "C", awayId: "D" },
      { homeId: "A", awayId: "E" },
    ];
    expect(r4(rotationPenalty("A", "C", 4, earlier))).toBe(-4.8);
  });

  it("a club only in an older Headline pays fatigue, not rotation", () => {
    // B: not in the last two; 1 Headline vs allowance 0.6 -> -0.4.
    const earlier = [
      { homeId: "A", awayId: "B" },
      { homeId: "C", awayId: "D" },
      { homeId: "E", awayId: "F" },
    ];
    expect(r4(rotationPenalty("B", "G", 4, earlier))).toBe(-0.4);
  });

  it("no earlier Headlines, no penalty", () => {
    expect(rotationPenalty("A", "B", 20, [])).toBe(0);
  });
});

describe("compareRanked: ADR 0014 D2 tiebreaks", () => {
  const base = {
    score: 1,
    bestQualityPosition: 3,
    kickoffTime: new Date("2026-10-04T14:00:00Z"),
    providerMatchId: "100",
  };
  const order = (...xs: (typeof base)[]) =>
    [...xs].sort(compareRanked).map((x) => x.providerMatchId);

  it("higher score first", () => {
    expect(
      order(
        { ...base, providerMatchId: "1" },
        { ...base, score: 2, providerMatchId: "2" },
      ),
    ).toEqual(["2", "1"]);
  });

  it("then the better single club (lower quality position)", () => {
    expect(
      order(
        { ...base, providerMatchId: "1" },
        { ...base, bestQualityPosition: 1, providerMatchId: "2" },
      ),
    ).toEqual(["2", "1"]);
  });

  it("then the earliest kickoff", () => {
    expect(
      order(
        { ...base, providerMatchId: "1" },
        {
          ...base,
          kickoffTime: new Date("2026-10-04T11:30:00Z"),
          providerMatchId: "2",
        },
      ),
    ).toEqual(["2", "1"]);
  });

  it("then the numeric provider match id, so 9 sorts before 10", () => {
    expect(
      order(
        { ...base, providerMatchId: "10" },
        { ...base, providerMatchId: "9" },
      ),
    ).toEqual(["9", "10"]);
  });
});

describe("scoreCandidates", () => {
  // 20 clubs, position = previous position = i, ratings descending so the
  // Elo rank is also i. At GW12 every quality position is therefore i.
  const clubs: ScoreClub[] = Array.from({ length: 20 }, (_, k) => {
    const i = k + 1;
    return {
      teamId: `t${i}`,
      providerTeamId: `${1000 + i}`,
      position: i,
      previousPosition: i,
      rating: 1700 - 10 * i,
      form: { winRun: 0, lossRun: 0, points5: 7, games5: 5 },
    };
  });
  const zero = { swing: 0, swingFloor: 0, range: 0, rangeFloor: 0, contest: 0 };
  const candidate = (id: string, homeId: string, awayId: string) => ({
    fixtureId: id,
    providerMatchId: id,
    homeId,
    awayId,
    kickoffTime: new Date("2026-11-07T15:00:00Z"),
  });

  const ranked = scoreCandidates({
    gameweek: 12,
    clubs,
    candidates: [candidate("34", "t3", "t4"), candidate("12", "t1", "t2")],
    stakes: {
      "34": { title: zero, topFour: zero, relegation: zero },
      "12": {
        title: {
          swing: 0.1,
          swingFloor: 0.02,
          range: 0.3,
          rangeFloor: 0.1,
          contest: 0.2,
        },
        topFour: zero,
        relegation: zero,
      },
    },
    earlierHeadlines: [],
  });

  it("1st v 2nd: quality -1.5, closeness 11/12, mismatch -1/3, title interest 4.125", () => {
    const top = ranked[0];
    expect(top.fixtureId).toBe("12");
    expect(top.quality).toBe(-1.5);
    expect(r4(top.closeness)).toBe(0.9167);
    expect(r4(top.mismatch)).toBe(-0.3333);
    expect(r4(top.interest.title)).toBe(4.125);
    expect(r4(top.score)).toBe(2.2917);
  });

  it("3rd v 4th with nothing at stake: quality and mismatch only", () => {
    const second = ranked[1];
    expect(second.fixtureId).toBe("34");
    expect(r4(second.score)).toBe(-3.8333);
    expect(second.form).toBe(0);
    expect(second.surprise).toBe(0);
    expect(second.rotation).toBe(0);
  });

  it("throws when a candidate has no simulated stakes", () => {
    expect(() =>
      scoreCandidates({
        gameweek: 12,
        clubs,
        candidates: [candidate("56", "t5", "t6")],
        stakes: {},
        earlierHeadlines: [],
      }),
    ).toThrow(/56/);
  });
});
