import { describe, expect, it } from "vitest";
import { buildHeadlineWhy, contenderIds, GAP_SCALE } from "./headline-why";

// Staging GW13's real record (issue #237): relative ratings, mostly negative.
const GW13 = {
  v: 1,
  seed: 955055840,
  method: "headline-v5",
  top3: [
    { fixtureId: "m1", score: 0.9645599890699681 },
    { fixtureId: "m2", score: -1.7290283402058515 },
    { fixtureId: "m3", score: -5.313561484814166 },
  ],
};
const labels: Record<string, string> = {
  m1: "Bournemouth v Brighton",
  m2: "Arsenal v Tottenham",
  m3: "Wolves v Everton",
};
const labelFor = (id: string) => labels[id] ?? null;

describe("contenderIds", () => {
  it("returns the runners-up, not the Headline itself", () => {
    expect(contenderIds(GW13)).toEqual(["m2", "m3"]);
  });

  it("is empty for a fallback record, a missing record, or junk", () => {
    expect(
      contenderIds({ v: 1, seed: null, top3: [], method: "fallback" }),
    ).toEqual([]);
    expect(contenderIds(null)).toEqual([]);
    expect(contenderIds({ top3: "nope" })).toEqual([]);
    expect(contenderIds({ top3: [{ fixtureId: 3, score: "x" }] })).toEqual([]);
  });
});

describe("buildHeadlineWhy", () => {
  it("scales each runner-up by its gap to the Headline on a fixed scale", () => {
    const why = buildHeadlineWhy(
      "Bournemouth 5th, 1 pt off the top four",
      GW13,
      labelFor,
      null,
      "m1",
    );
    expect(why?.reason).toBe("Bournemouth 5th, 1 pt off the top four");
    expect(why?.headlineLabel).toBe("Bournemouth v Brighton");
    expect(why?.contenders.map((c) => c.label)).toEqual([
      "Arsenal v Tottenham",
      "Wolves v Everton",
    ]);
    // Gap 2.69 on a 6-point scale -> about 0.55; gap 6.28 -> empty.
    expect(why?.contenders[0].closeness).toBeCloseTo(
      1 - (0.9645599890699681 + 1.7290283402058515) / GAP_SCALE,
    );
    expect(why?.contenders[1].closeness).toBe(0);
  });

  it("flags a runner-up that is this week's Random match", () => {
    const why = buildHeadlineWhy("r", GW13, labelFor, "m3", "m1");
    expect(why?.contenders.map((c) => c.isRandomPick)).toEqual([false, true]);
  });

  it("drops a runner-up whose fixture couldn't be labelled", () => {
    const why = buildHeadlineWhy(
      "r",
      GW13,
      (id) => (id === "m3" ? "W v E" : null),
      null,
      "m1",
    );
    expect(why?.contenders.map((c) => c.label)).toEqual(["W v E"]);
  });

  it("keeps the reason with no runners-up when the record has none", () => {
    expect(buildHeadlineWhy("r", null, labelFor, null, "m1")).toEqual({
      reason: "r",
      headlineLabel: "Bournemouth v Brighton",
      contenders: [],
    });
  });

  it("shows no bars when the record's top entry isn't this Headline", () => {
    expect(
      buildHeadlineWhy("r", GW13, labelFor, null, "some-other-match"),
    ).toEqual({
      reason: "r",
      headlineLabel: "",
      contenders: [],
    });
  });

  it("is null without a reason, whatever the record holds", () => {
    expect(buildHeadlineWhy(null, GW13, labelFor, null, "m1")).toBeNull();
    expect(buildHeadlineWhy("", GW13, labelFor, null, "m1")).toBeNull();
  });
});
