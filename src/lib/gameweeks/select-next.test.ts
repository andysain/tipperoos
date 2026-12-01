import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  LIVE_STANDINGS_STALE_MS,
  selectNextGameweekSlots,
} from "./select-next";

// Golden values hand-derived per issue #92's decision log. Proven
// end-to-end (gameweeks/matches/team_standings/teams reads -> rule
// evaluation -> gameweeks write) against an in-memory fake that persists
// inserts/updates so a repeat call in the same test sees them, mirroring
// scripts/scripted-gameweek-simulation and src/lib/gameweeks/sync-scoring's
// test doubles.

interface Row {
  [key: string]: unknown;
}

function filterable(rows: Row[]): {
  eq: (col: string, val: unknown) => ReturnType<typeof filterable>;
  in: (col: string, vals: readonly unknown[]) => ReturnType<typeof filterable>;
  order: () => ReturnType<typeof filterable>;
  then: (resolve: (result: { data: Row[]; error: null }) => void) => void;
} {
  return {
    eq: (col, val) => filterable(rows.filter((r) => r[col] === val)),
    in: (col, vals) => filterable(rows.filter((r) => vals.includes(r[col]))),
    order: () => filterable(rows),
    then: (resolve) => resolve({ data: rows, error: null }),
  };
}

function fakeSupabase(seed: {
  competitions?: Row[];
  gameweeks?: Row[];
  matches?: Row[];
  team_standings?: Row[];
  teams?: Row[];
}) {
  const tables: Record<string, Row[]> = {
    competitions: seed.competitions ?? [],
    gameweeks: seed.gameweeks ?? [],
    matches: seed.matches ?? [],
    team_standings: seed.team_standings ?? [],
    teams: seed.teams ?? [],
  };

  const client = {
    from: (table: string) => ({
      select: (_cols: string) => filterable(tables[table]),
      insert: (row: Row) => {
        tables[table].push(row);
        return Promise.resolve({ error: null });
      },
      update: (changes: Row) => ({
        eq: (col: string, val: unknown) => {
          const index = tables[table].findIndex((r) => r[col] === val);
          if (index >= 0) {
            tables[table][index] = { ...tables[table][index], ...changes };
          }
          return Promise.resolve({ error: null });
        },
      }),
    }),
  } as unknown as SupabaseClient;

  return { client, tables };
}

const COMPETITION = { id: "c1", created_at: "2026-01-01T00:00:00Z" };

// Before match()'s default kickoff, so the next round's fixtures are still
// pickable (issue #231 filters out kicked-off and locked fixtures).
const BEFORE_GW2_KICKOFFS = new Date("2026-08-20T00:00:00Z");

function gameweek(overrides: Partial<Row> = {}): Row {
  return {
    id: `gw-${overrides.number ?? 1}`,
    competition_id: "c1",
    season_id: "s1",
    number: 1,
    match_1_id: null,
    match_2_id: null,
    match_1_voided_at: null,
    match_2_voided_at: null,
    ...overrides,
  };
}

function match(id: string, overrides: Partial<Row> = {}): Row {
  return {
    id,
    season_id: "s1",
    team_a_id: `team-${id}-a`,
    team_b_id: `team-${id}-b`,
    kickoff_time: "2026-08-22T15:00:00Z",
    status: "scheduled",
    matchday: 2,
    provider_match_id: id,
    ...overrides,
  };
}

const TEAMS = [
  { id: "team-m3-a", previous_season_position: 1 },
  { id: "team-m3-b", previous_season_position: 10 },
  { id: "team-m4-a", previous_season_position: 5 },
  { id: "team-m4-b", previous_season_position: 15 },
  { id: "team-m1-a", previous_season_position: 3 },
  { id: "team-m1-b", previous_season_position: 8 },
  { id: "team-m2-a", previous_season_position: 12 },
  { id: "team-m2-b", previous_season_position: 20 },
];

describe("selectNextGameweekSlots", () => {
  it("no-ops when no competitions exist", async () => {
    const { client } = fakeSupabase({});
    expect(await selectNextGameweekSlots(client)).toBe(0);
  });

  it("only evaluates competitions passed via options.competitionIds, ignoring an eligible one left out", async () => {
    const otherCompetition = { id: "c2", created_at: "2026-01-02T00:00:00Z" };
    const { client, tables } = fakeSupabase({
      competitions: [COMPETITION, otherCompetition],
      gameweeks: [
        gameweek({ number: 1, match_1_id: "m1", match_2_id: "m2" }),
        gameweek({
          id: "gw-c2-1",
          competition_id: "c2",
          number: 1,
          match_1_id: "m1",
          match_2_id: "m2",
        }),
      ],
      matches: [
        match("m1", { status: "completed", matchday: 1 }),
        match("m2", { status: "completed", matchday: 1 }),
        match("m3", { matchday: 2 }),
        match("m4", { matchday: 2 }),
      ],
      teams: TEAMS,
    });

    const selected = await selectNextGameweekSlots(client, {
      competitionIds: ["c1"],
      now: BEFORE_GW2_KICKOFFS,
      random: () => 0,
    });

    expect(selected).toBe(1);
    expect(
      tables.gameweeks.some((g) => g.competition_id === "c1" && g.number === 2),
    ).toBe(true);
    expect(
      tables.gameweeks.some((g) => g.competition_id === "c2" && g.number === 2),
    ).toBe(false);
  });

  it("selects and writes gameweek 2 once round 1 is complete", async () => {
    const { client, tables } = fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [
        gameweek({
          number: 1,
          match_1_id: "m1",
          match_2_id: "m2",
        }),
      ],
      matches: [
        match("m1", { status: "completed", matchday: 1 }),
        match("m2", { status: "completed", matchday: 1 }),
        // Gameweek 2's fixture pool.
        match("m3", { matchday: 2, kickoff_time: "2026-08-29T15:00:00Z" }),
        match("m4", { matchday: 2, kickoff_time: "2026-08-29T17:30:00Z" }),
      ],
      teams: TEAMS,
    });

    const selected = await selectNextGameweekSlots(client, {
      now: new Date("2026-08-25T00:00:00Z"),
      random: () => 0,
    });

    expect(selected).toBe(1);
    expect(tables.gameweeks.length).toBe(2);
    const gw2 = tables.gameweeks.find((g) => g.number === 2);
    expect(gw2).toBeDefined();
    expect(gw2?.match_1_id).not.toBeNull();
    expect(gw2?.competition_id).toBe("c1");
    expect(gw2?.season_id).toBe("s1");
  });

  it("is write-once: a repeat call leaves an already-selected gameweek untouched", async () => {
    const { client, tables } = fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [
        gameweek({ number: 1, match_1_id: "m1", match_2_id: "m2" }),
        gameweek({
          id: "gw-2",
          number: 2,
          match_1_id: "m3",
          match_2_id: "m4",
        }),
      ],
      matches: [
        match("m1", { status: "completed", matchday: 1 }),
        match("m2", { status: "completed", matchday: 1 }),
        match("m3", { matchday: 2 }),
        match("m4", { matchday: 2 }),
      ],
      teams: TEAMS,
    });

    const selected = await selectNextGameweekSlots(client);

    expect(selected).toBe(0);
    expect(tables.gameweeks.length).toBe(2);
    const gw2 = tables.gameweeks.find((g) => g.number === 2);
    expect(gw2?.match_1_id).toBe("m3");
    expect(gw2?.match_2_id).toBe("m4");
  });

  it("leaves an already-selected gameweek with a legitimate Skipped Slot (match_2_id null) untouched", async () => {
    const { client, tables } = fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [
        gameweek({ number: 1, match_1_id: "m1", match_2_id: "m2" }),
        gameweek({
          id: "gw-2",
          number: 2,
          match_1_id: "m3",
          match_2_id: null,
        }),
      ],
      matches: [
        match("m1", { status: "completed", matchday: 1 }),
        match("m2", { status: "completed", matchday: 1 }),
        match("m3", { matchday: 2 }),
      ],
      teams: TEAMS,
    });

    const selected = await selectNextGameweekSlots(client);

    expect(selected).toBe(0);
    const gw2 = tables.gameweeks.find((g) => g.number === 2);
    expect(gw2?.match_1_id).toBe("m3");
    expect(gw2?.match_2_id).toBeNull();
  });

  it("no-ops cleanly at end of season (no fixtures for the next matchday)", async () => {
    const { client, tables } = fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [gameweek({ number: 38, match_1_id: "m1", match_2_id: "m2" })],
      matches: [
        match("m1", { status: "completed", matchday: 38 }),
        match("m2", { status: "completed", matchday: 38 }),
      ],
      teams: TEAMS,
    });

    const selected = await selectNextGameweekSlots(client);

    expect(selected).toBe(0);
    expect(tables.gameweeks.length).toBe(1);
  });

  it("lets a club from the previous gameweek's Match 1 headline again", async () => {
    // m1 (previous Match 1) is team-m1-a/team-m1-b. Gameweek 2's best-ranked
    // fixture, m3, reuses team-m1-a -- it must still win on position, since
    // repeat clubs are no longer excluded (otherwise the season's biggest
    // matchups get skipped whenever a top club headlined the week before).
    const { client, tables } = fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [gameweek({ number: 1, match_1_id: "m1", match_2_id: "m2" })],
      matches: [
        match("m1", { status: "completed", matchday: 1 }),
        match("m2", { status: "completed", matchday: 1 }),
        match("m3", {
          matchday: 2,
          team_a_id: "team-m1-a", // reuses previous Match 1's club
          team_b_id: "team-fresh",
        }),
        match("m4", {
          matchday: 2,
          team_a_id: "team-m4-a",
          team_b_id: "team-m4-b",
        }),
      ],
      teams: [...TEAMS, { id: "team-fresh", previous_season_position: 2 }],
    });

    await selectNextGameweekSlots(client, {
      now: BEFORE_GW2_KICKOFFS,
      random: () => 0,
    });

    const gw2 = tables.gameweeks.find((g) => g.number === 2);
    // m3 averages 2.5 (positions 3 and 2) against m4's 10 (5 and 15).
    expect(gw2?.match_1_id).toBe("m3");
  });
});

// Issue #231 / ADR 0014 D6: candidates are only fixtures that can still be
// picked -- `scheduled` and not yet inside the 5-minute pick-lock window.
describe("selectNextGameweekSlots candidate pool (issue #231)", () => {
  const NOW = new Date("2026-08-25T12:00:00Z");
  const FUTURE = "2026-08-29T15:00:00Z";

  const POOL_TEAMS = [
    { id: "team-top-a", previous_season_position: 1 },
    { id: "team-top-b", previous_season_position: 2 },
    { id: "team-next-a", previous_season_position: 3 },
    { id: "team-next-b", previous_season_position: 4 },
    { id: "team-pp-a", previous_season_position: 10 },
    { id: "team-pp-b", previous_season_position: 11 },
    { id: "team-other-a", previous_season_position: 12 },
    { id: "team-other-b", previous_season_position: 13 },
  ];

  function seed(gw2Fixtures: Row[]) {
    return fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [gameweek({ number: 1, match_1_id: "m1", match_2_id: "m2" })],
      matches: [
        match("m1", { status: "completed", matchday: 1 }),
        match("m2", { status: "completed", matchday: 1 }),
        ...gw2Fixtures,
      ],
      teams: POOL_TEAMS,
    });
  }

  const top = (overrides: Partial<Row>) =>
    match("top", {
      kickoff_time: FUTURE,
      provider_match_id: "100",
      ...overrides,
    });
  const next = () =>
    match("next", { kickoff_time: FUTURE, provider_match_id: "101" });
  const other = () =>
    match("other", { kickoff_time: FUTURE, provider_match_id: "103" });

  async function selectGw2(tables: ReturnType<typeof seed>) {
    const selected = await selectNextGameweekSlots(tables.client, {
      now: NOW,
      random: () => 0,
    });
    return {
      selected,
      gw2: tables.tables.gameweeks.find((g) => g.number === 2),
    };
  }

  it("never picks a completed fixture as Match 1, even when it tops the ranking", async () => {
    const { gw2 } = await selectGw2(
      seed([
        top({ status: "completed", kickoff_time: "2026-08-24T15:00:00Z" }),
        next(),
      ]),
    );
    expect(gw2?.match_1_id).toBe("next");
  });

  it("never picks a still-`scheduled` fixture whose kickoff has passed", async () => {
    const { gw2 } = await selectGw2(
      seed([top({ kickoff_time: "2026-08-25T11:00:00Z" }), next()]),
    );
    expect(gw2?.match_1_id).toBe("next");
  });

  it("excludes a fixture already inside its 5-minute pick-lock window", async () => {
    const { gw2 } = await selectGw2(
      seed([top({ kickoff_time: "2026-08-25T12:04:00Z" }), next()]),
    );
    expect(gw2?.match_1_id).toBe("next");
  });

  it("keeps a fixture just outside the lock window eligible", async () => {
    const { gw2 } = await selectGw2(
      seed([top({ kickoff_time: "2026-08-25T12:06:00Z" }), next()]),
    );
    expect(gw2?.match_1_id).toBe("top");
  });

  it("never draws a postponed fixture with a future kickoff as Match 2", async () => {
    // Unfiltered, Match 2's pool would be [pp, other] and random 0 draws pp.
    const { gw2 } = await selectGw2(
      seed([
        top({}),
        match("pp", {
          status: "postponed",
          kickoff_time: FUTURE,
          provider_match_id: "102",
        }),
        other(),
      ]),
    );
    expect(gw2?.match_1_id).toBe("top");
    expect(gw2?.match_2_id).toBe("other");
  });

  it("writes nothing when no fixture in the next round can still be picked", async () => {
    const tables = seed([
      top({ status: "completed", kickoff_time: "2026-08-24T15:00:00Z" }),
      match("pp", { status: "postponed", kickoff_time: FUTURE }),
    ]);
    const { selected, gw2 } = await selectGw2(tables);
    expect(selected).toBe(0);
    expect(gw2).toBeUndefined();
    expect(tables.tables.gameweeks.length).toBe(1);
  });
});

describe("LIVE_STANDINGS_STALE_MS", () => {
  // Standings older than 48 hours are stale (issue #92 D4). Pinned as a
  // literal because a second reader now shares it (issue #214).
  it("is 48 hours", () => {
    expect(LIVE_STANDINGS_STALE_MS).toBe(172800000);
  });
});

// Issue #232 / ADR 0014 D5: round N+1 is selected once all of round N is
// done (fixtures kicking off before round N+1's first kickoff), or 48h
// before that first kickoff -- not as soon as round N's Tipped Matches end.
describe("selectNextGameweekSlots end-of-round timing (issue #232)", () => {
  const GW2_KICKOFF = "2026-08-29T11:30:00Z";

  function seed(round1: Row[], gw2: Row[] = []) {
    return fakeSupabase({
      competitions: [COMPETITION],
      gameweeks: [gameweek({ number: 1, match_1_id: "m1", match_2_id: "m2" })],
      matches: [
        match("m1", {
          status: "completed",
          matchday: 1,
          kickoff_time: "2026-08-22T11:30:00Z",
        }),
        match("m2", {
          status: "completed",
          matchday: 1,
          kickoff_time: "2026-08-22T14:00:00Z",
        }),
        ...round1,
        match("m3", { matchday: 2, kickoff_time: GW2_KICKOFF }),
        match("m4", { matchday: 2, kickoff_time: "2026-08-29T14:00:00Z" }),
        ...gw2,
      ],
      teams: TEAMS,
    });
  }
  const mondayNight = (status: string) =>
    match("mon", {
      matchday: 1,
      status,
      kickoff_time: "2026-08-24T19:00:00Z",
    });

  it("waits while a non-tipped round-1 fixture is unplayed, even with both Tipped Matches done", async () => {
    const { client, tables } = seed([mondayNight("scheduled")]);
    const selected = await selectNextGameweekSlots(client, {
      now: new Date("2026-08-24T18:00:00Z"),
      random: () => 0,
    });
    expect(selected).toBe(0);
    expect(tables.gameweeks.length).toBe(1);
  });

  it("selects once the round's last result is in, and never re-rolls it", async () => {
    const { client, tables } = seed([mondayNight("completed")]);
    const now = new Date("2026-08-24T21:30:00Z");
    expect(
      await selectNextGameweekSlots(client, { now, random: () => 0 }),
    ).toBe(1);
    const first = { ...tables.gameweeks.find((g) => g.number === 2) };
    expect(
      await selectNextGameweekSlots(client, { now, random: () => 0.99 }),
    ).toBe(0);
    expect(tables.gameweeks.find((g) => g.number === 2)).toEqual(first);
  });

  it("falls back 48 hours before round 2's first kickoff when round 1 can't finish", async () => {
    const { client } = seed([mondayNight("scheduled")]);
    const fallback = new Date(
      new Date(GW2_KICKOFF).getTime() - 48 * 60 * 60 * 1000,
    );
    expect(
      await selectNextGameweekSlots(client, {
        now: new Date(fallback.getTime() - 60_000),
      }),
    ).toBe(0);
    expect(
      await selectNextGameweekSlots(client, { now: fallback, random: () => 0 }),
    ).toBe(1);
  });

  it("a brought-forward round-2 fixture already played doesn't drag the first kickoff into the past (D1)", async () => {
    const { client, tables } = seed(
      [mondayNight("scheduled")],
      [
        match("early-done", {
          matchday: 2,
          status: "completed",
          kickoff_time: "2026-08-20T19:00:00Z",
        }),
        match("early-live", {
          matchday: 2,
          status: "scheduled", // IN_PLAY maps to scheduled
          kickoff_time: "2026-08-24T17:30:00Z",
        }),
      ],
    );
    const selected = await selectNextGameweekSlots(client, {
      now: new Date("2026-08-24T18:00:00Z"),
      random: () => 0,
    });
    expect(selected).toBe(0);
    expect(tables.gameweeks.length).toBe(1);
  });
});
