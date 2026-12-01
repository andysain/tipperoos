import { describe, expect, it } from "vitest";
import {
  SELECTION_FALLBACK_MS,
  isRoundReadyForSelection,
  type RoundFixture,
} from "./round-ready";

// Golden values hand-derived from issue #232's Rule / ADR 0014 D5: round
// N+1 is selected once every round-N fixture kicking off before round N+1's
// first kickoff is completed or postponed, or once `now` is within 48h of
// that first kickoff -- whichever comes first.

const HOUR = 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

function fixture(kickoff: string, status: string): RoundFixture {
  return { kickoffTime: at(kickoff), status };
}

// A weekend round: Sat 15:00 to Mon 20:00 UTC. Next round starts the
// following Saturday 11:30 UTC.
const weekendRound = (mondayStatus: string) => [
  fixture("2026-12-05T15:00:00Z", "completed"),
  fixture("2026-12-06T16:30:00Z", "completed"),
  fixture("2026-12-07T20:00:00Z", mondayStatus),
];
const nextSaturday = at("2026-12-12T11:30:00Z");

describe("isRoundReadyForSelection", () => {
  it("weekend round: not ready while Monday night's game is still to finish", () => {
    expect(
      isRoundReadyForSelection({
        roundFixtures: weekendRound("scheduled"),
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-07T21:00:00Z"),
      }),
    ).toBe(false);
  });

  it("weekend round: ready as soon as the last result is in", () => {
    expect(
      isRoundReadyForSelection({
        roundFixtures: weekendRound("completed"),
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-07T22:00:00Z"),
      }),
    ).toBe(true);
  });

  it("midweek: a Monday game before a Tuesday round is only overtaken at the 48-hour mark", () => {
    const tuesday = at("2026-12-15T19:30:00Z");
    const roundFixtures = [
      fixture("2026-12-13T14:00:00Z", "completed"),
      fixture("2026-12-14T20:00:00Z", "scheduled"),
    ];
    expect(
      isRoundReadyForSelection({
        roundFixtures,
        nextRoundFirstKickoff: tuesday,
        now: new Date(tuesday.getTime() - 48 * HOUR - 1),
      }),
    ).toBe(false);
    expect(
      isRoundReadyForSelection({
        roundFixtures,
        nextRoundFirstKickoff: tuesday,
        now: new Date(tuesday.getTime() - 48 * HOUR),
      }),
    ).toBe(true);
  });

  it("ignores a rearranged round-N fixture dated after round N+1 starts", () => {
    expect(
      isRoundReadyForSelection({
        roundFixtures: [
          fixture("2026-12-05T15:00:00Z", "completed"),
          fixture("2027-01-20T19:30:00Z", "scheduled"),
        ],
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-06T09:00:00Z"),
      }),
    ).toBe(true);
  });

  it("counts a postponed fixture as done", () => {
    expect(
      isRoundReadyForSelection({
        roundFixtures: weekendRound("postponed"),
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-07T10:00:00Z"),
      }),
    ).toBe(true);
  });

  it("a fixture stuck at scheduled (awarded) is overtaken by the fallback", () => {
    const roundFixtures = weekendRound("scheduled");
    expect(
      isRoundReadyForSelection({
        roundFixtures,
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-10T11:00:00Z"),
      }),
    ).toBe(false);
    expect(
      isRoundReadyForSelection({
        roundFixtures,
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-10T11:30:00Z"),
      }),
    ).toBe(true);
  });

  it("is not ready with no pickable next-round fixture (end of season or nothing left)", () => {
    expect(
      isRoundReadyForSelection({
        roundFixtures: weekendRound("completed"),
        nextRoundFirstKickoff: null,
        now: at("2026-12-08T10:00:00Z"),
      }),
    ).toBe(false);
  });

  it("an empty round N (after the kickoff filter) is ready -- nothing to wait for", () => {
    expect(
      isRoundReadyForSelection({
        roundFixtures: [],
        nextRoundFirstKickoff: nextSaturday,
        now: at("2026-12-06T09:00:00Z"),
      }),
    ).toBe(true);
  });
});

// Sweeps `now` hourly from a week out towards the kickoff and returns how
// many hours before it selection first becomes ready (168 = already ready a
// week out; 48 = only via the fallback).
function firstReadyHoursBefore(
  roundFixtures: RoundFixture[],
  kickoff: Date,
): number | null {
  for (let hours = 168; hours >= 0; hours -= 1) {
    const now = new Date(kickoff.getTime() - hours * HOUR);
    if (
      isRoundReadyForSelection({
        roundFixtures,
        nextRoundFirstKickoff: kickoff,
        now,
      })
    )
      return hours;
  }
  return null;
}

describe("isRoundReadyForSelection golden timings", () => {
  it("pins the fallback window at 48 h", () => {
    expect(SELECTION_FALLBACK_MS).toBe(172_800_000);
    expect(SELECTION_FALLBACK_MS / HOUR).toBe(48);
  });

  it("a finished round is ready a week out", () => {
    expect(firstReadyHoursBefore(weekendRound("completed"), nextSaturday)).toBe(
      168,
    );
  });

  it("a postponed straggler doesn't hold it back", () => {
    expect(firstReadyHoursBefore(weekendRound("postponed"), nextSaturday)).toBe(
      168,
    );
  });

  it("a fixture rearranged past the next round's start doesn't hold it back", () => {
    expect(
      firstReadyHoursBefore(
        [
          fixture("2026-12-05T15:00:00Z", "completed"),
          fixture("2027-01-20T19:30:00Z", "scheduled"),
        ],
        nextSaturday,
      ),
    ).toBe(168);
  });

  it("a stuck (awarded) fixture is overtaken exactly 48 h out", () => {
    expect(firstReadyHoursBefore(weekendRound("scheduled"), nextSaturday)).toBe(
      48,
    );
  });
});
