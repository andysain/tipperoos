import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  LIVE_STANDINGS_STALE_MS,
  selectNextGameweekSlots,
} from "./select-next";
import { seedFor, simulateSeason } from "@/lib/match-selection/simulate";
import { MAX_REASON_LENGTH, reasonLine } from "@/lib/match-selection/reason";

// Pass-through spy, so a test can count simulations per selection pass (D6).
vi.mock("@/lib/match-selection/simulate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/match-selection/simulate")>();
  return { ...actual, simulateSeason: vi.fn(actual.simulateSeason) };
});

// Pass-through spy, so a test can see which club names reach the reason (#246 D9).
vi.mock("@/lib/match-selection/reason", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/match-selection/reason")>();
  return { ...actual, reasonLine: vi.fn(actual.reasonLine) };
});

// Golden values hand-derived per issue #92's decision log. Proven
// end-to-end (gameweeks/matches/team_standings/teams reads -> rule
// evaluation -> gameweeks write) against an in-memory fake that persists
// inserts/updates so a repeat call in the same test sees them, mirroring
// scripts/scripted-gameweek-simulation and src/lib/gameweeks/sync-scoring's
// test doubles.

interface Row {
  [key: string]: unknown;
}

type Filter = (r: Row) => boolean;

// Chainable read: filters narrow, `.order()` keys sort in call order (primary
// first) when the query resolves, so production's explicit ordering is real.
function filterable(
  rows: Row[],
  orders: string[] = [],
  onResolve: () => void = () => {},
): {
  eq: (col: string, val: unknown) => ReturnType<typeof filterable>;
  in: (col: string, vals: readonly unknown[]) => ReturnType<typeof filterable>;
  is: (col: string, val: null) => ReturnType<typeof filterable>;
  order: (col: string) => ReturnType<typeof filterable>;
  maybeSingle: () => Promise<{ data: Row | null; error: null }>;
  then: (resolve: (result: { data: Row[]; error: null }) => void) => void;
} {
  const narrow = (f: Filter) => filterable(rows.filter(f), orders, onResolve);
  const sorted = () =>
    [...rows].sort((a, b) => {
      for (const col of orders) {
        const [x, y] = [String(a[col]), String(b[col])];
        if (x !== y) return x < y ? -1 : 1;
      }
      return 0;
    });
  return {
    eq: (col, val) => narrow((r) => r[col] === val),
    in: (col, vals) => narrow((r) => vals.includes(r[col])),
    is: (col, val) => narrow((r) => (r[col] ?? null) === val),
    order: (col) => filterable(rows, [...orders, col], onResolve),
    maybeSingle: () => {
      onResolve();
      return Promise.resolve({ data: sorted()[0] ?? null, error: null });
    },
    then: (resolve) => {
      onResolve();
      resolve({ data: sorted(), error: null });
    },
  };
}

function fakeSupabase(
  seed: {
    competitions?: Row[];
    gameweeks?: Row[];
    matches?: Row[];
    team_standings?: Row[];
    teams?: Row[];
    seasons?: Row[];
  },
  hooks: { onSelect?: (table: string) => void } = {},
) {
  const tables: Record<string, Row[]> = {
    competitions: seed.competitions ?? [],
    gameweeks: seed.gameweeks ?? [],
    matches: seed.matches ?? [],
    team_standings: seed.team_standings ?? [],
    teams: seed.teams ?? [],
    seasons: seed.seasons ?? [],
    sync_log: [],
  };

  // update(...).eq(...).is(...)[.select()] -- filters apply when it resolves,
  // and the updated rows come back as `data` (production checks for 0 rows).
  function updater(table: string, changes: Row, filters: Filter[]) {
    const apply = () => {
      const hits: Row[] = [];
      tables[table] = tables[table].map((r) => {
        if (!filters.every((f) => f(r))) return r;
        const next = { ...r, ...changes };
        hits.push(next);
        return next;
      });
      return { data: hits, error: null };
    };
    return {
      eq: (col: string, val: unknown) =>
        updater(table, changes, [...filters, (r) => r[col] === val]),
      is: (col: string, val: null) =>
        updater(table, changes, [...filters, (r) => (r[col] ?? null) === val]),
      select: () => Promise.resolve(apply()),
      then: (resolve: (result: { data: Row[]; error: null }) => void) =>
        resolve(apply()),
    };
  }

  const client = {
    from: (table: string) => ({
      select: (_cols: string) =>
        filterable(tables[table], [], () => hooks.onSelect?.(table)),
      insert: (row: Row) => {
        tables[table].push(row);
        return Promise.resolve({ error: null });
      },
      update: (changes: Row) => updater(table, changes, []),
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

// Issue #236 / ADR 0014 D4, D7, D8, D11: the Headline (Match 1) is chosen by
// stakes and closeness, with a loud fallback to the old rule.
//
// The world: gameweek 10 of a 20-club season, two rounds left in the table.
// t1 (25 pts) v t2 (24) is the title decider; top four and relegation are
// already settled on points. Last season's table is the live one reversed, and
// every club has played 9 (< 10), so the old rule ranks on last season and
// picks t19 v t20 -- the v5 pick must differ to prove the switch.
describe("selectNextGameweekSlots Headline v5 (issue #236)", () => {
  const CLUBS = Array.from({ length: 20 }, (_, i) => `t${i + 1}`);
  const POINTS = [
    25, 24, 20, 19, 10, 10, 9, 9, 9, 8, 8, 8, 8, 7, 7, 7, 7, 0, 0, 0,
  ];
  const GW10_KICKOFF = "2026-10-24T14:00:00Z";
  const MORE_THAN_48H = new Date("2026-10-21T00:00:00Z");
  const WITHIN_48H = new Date("2026-10-23T00:00:00Z");
  const TITLE_DECIDER = "g10-1"; // t1 v t2
  const OLD_RULE_PICK = "g10-10"; // t19 v t20

  const pairs = (order: number[][]) =>
    order.map(([h, a]) => [`t${h}`, `t${a}`] as const);
  const GW9 = pairs([
    [1, 3],
    [2, 4],
    [5, 7],
    [6, 8],
    [9, 11],
    [10, 12],
    [13, 15],
    [14, 16],
    [17, 18],
    [19, 20],
  ]);
  const GW10 = pairs(
    Array.from({ length: 10 }, (_, i) => [2 * i + 1, 2 * i + 2]),
  );
  const GW11 = GW9.map(([h, a]) => [a, h] as const);

  function world(
    opts: {
      startRatings?: Record<string, number> | null;
      omitRating?: string;
      omitGw9?: string;
      played?: number;
      standings?: boolean;
      competitions?: string[];
    } = {},
    hooks: { onSelect?: (table: string) => void } = {},
  ) {
    const competitions = opts.competitions ?? ["c1"];
    const ratings = Object.fromEntries(
      CLUBS.filter((t) => t !== opts.omitRating).map((t, i) => [
        t,
        1700 - 15 * i,
      ]),
    );
    const fixture = (
      id: string,
      [home, away]: readonly [string, string],
      matchday: number,
      extra: Partial<Row>,
    ) =>
      match(id, {
        team_a_id: home,
        team_b_id: away,
        matchday,
        provider_match_id: String(
          1000 + matchday * 20 + Number(id.split("-")[1]),
        ),
        team_a_score: null,
        team_b_score: null,
        ...extra,
      });
    const matches = [
      ...GW9.filter(([h, a]) => h !== opts.omitGw9 && a !== opts.omitGw9).map(
        (p, i) =>
          fixture(`g9-${i + 1}`, p, 9, {
            status: "completed",
            kickoff_time: "2026-10-17T14:00:00Z",
            team_a_score: 1,
            team_b_score: 0,
          }),
      ),
      ...GW10.map((p, i) =>
        fixture(`g10-${i + 1}`, p, 10, { kickoff_time: GW10_KICKOFF }),
      ),
      ...GW11.map((p, i) =>
        fixture(`g11-${i + 1}`, p, 11, {
          kickoff_time: "2026-10-31T15:00:00Z",
        }),
      ),
    ];
    return fakeSupabase(
      {
        competitions: competitions.map((id, i) => ({
          id,
          created_at: `2026-01-0${i + 1}T00:00:00Z`,
        })),
        gameweeks: competitions.map((c) =>
          gameweek({
            id: `gw-${c}-9`,
            competition_id: c,
            number: 9,
            match_1_id: "g9-1",
            match_2_id: "g9-2",
          }),
        ),
        matches,
        seasons: [
          {
            id: "s1",
            start_ratings:
              opts.startRatings === undefined ? ratings : opts.startRatings,
          },
        ],
        team_standings:
          opts.standings === false
            ? []
            : CLUBS.map((t, i) => ({
                season_id: "s1",
                team_id: t,
                position: i + 1,
                played: opts.played ?? 9,
                points: POINTS[i],
                goal_difference: 10 - i,
                updated_at: "2026-10-20T00:00:00Z",
              })),
        teams: CLUBS.map((t, i) => ({
          id: t,
          name: `Club ${i + 1} FC`,
          display_name: `Club ${i + 1}`,
          provider_team_id: `x${i + 1}`,
          previous_season_position: 20 - i,
        })),
      },
      hooks,
    );
  }

  const gw10 = (tables: Record<string, Row[]>, competition = "c1") =>
    tables.gameweeks.find(
      (g) => g.number === 10 && g.competition_id === competition,
    );

  beforeEach(() => {
    vi.mocked(simulateSeason).mockClear();
  });

  it("writes the v5 Headline, its reason and its selection record in one write", async () => {
    const { client, tables } = world();
    const selected = await selectNextGameweekSlots(client, {
      now: MORE_THAN_48H,
      random: () => 0,
    });

    expect(selected).toBe(1);
    const row = gw10(tables);
    expect(row?.match_1_id).toBe(TITLE_DECIDER);
    expect(row?.match_1_id).not.toBe(OLD_RULE_PICK);
    expect(row?.match_2_id).not.toBe(TITLE_DECIDER);
    const reason = row?.match_1_reason as string;
    // GW10 is before the title gate (#246 D8), so a title story is plain.
    expect(reason).toBe("1st v 2nd, 1 pt apart");
    // ...but the reason is built from the short club name, not teams.name (#246 D9).
    const reasonInput = vi.mocked(reasonLine).mock.calls.at(-1)?.[0];
    expect(reasonInput?.table.find((c) => c.teamId === "t1")?.name).toBe(
      "Club 1",
    );
    expect(reason.length).toBeLessThanOrEqual(MAX_REASON_LENGTH);
    const record = row?.match_1_selection as {
      v: number;
      seed: number;
      top3: { fixtureId: string; score: number }[];
      method: string;
    };
    expect(record.v).toBe(1);
    expect(record.seed).toBe(seedFor("s1", 10));
    expect(record.method).toBe("headline-v5");
    expect(record.top3.length).toBe(3);
    expect(record.top3[0].fixtureId).toBe(TITLE_DECIDER);
    expect(record.top3.every((t) => Number.isFinite(t.score))).toBe(true);
    expect(tables.sync_log.length).toBe(0);
  });

  it("falls back to the old rule straight away, loudly, when start_ratings is missing", async () => {
    // More than 48h out with the gate failing too: ratings are checked first.
    const { client, tables } = world({ startRatings: null, played: 0 });
    expect(await selectNextGameweekSlots(client, { now: MORE_THAN_48H })).toBe(
      1,
    );

    const row = gw10(tables);
    expect(row?.match_1_id).toBe(OLD_RULE_PICK);
    expect(row?.match_1_reason).toBeNull();
    expect(row?.match_1_selection).toEqual({
      v: 1,
      seed: null,
      top3: [],
      method: "fallback",
    });
    expect(tables.sync_log.length).toBe(1);
    const log = tables.sync_log[0];
    expect(log.status).toBe("failure");
    expect(log.sync_type).toBe("selection");
    expect(log.provider_name).toBe("football-data.org");
    expect(String(log.error_message)).toContain("c1");
    expect(String(log.error_message)).toContain("start_ratings");
    expect(vi.mocked(simulateSeason)).not.toHaveBeenCalled();
  });

  it("falls back when a club has no start rating and no completed result to trip foldRatings", async () => {
    const { client, tables } = world({ omitRating: "t20", omitGw9: "t20" });
    expect(await selectNextGameweekSlots(client, { now: MORE_THAN_48H })).toBe(
      1,
    );
    expect(gw10(tables)?.match_1_id).toBe(OLD_RULE_PICK);
    expect((gw10(tables)?.match_1_selection as { method: string }).method).toBe(
      "fallback",
    );
    expect(tables.sync_log.length).toBe(1);
    expect(String(tables.sync_log[0].error_message)).toContain("t20");
  });

  it("waits while standings are behind, more than 48 hours out", async () => {
    const { client, tables } = world({ played: 0 });
    expect(await selectNextGameweekSlots(client, { now: MORE_THAN_48H })).toBe(
      0,
    );
    expect(gw10(tables)).toBeUndefined();
    expect(tables.sync_log.length).toBe(0);
  });

  it("runs v5 on standings that are complete but behind, within 48 hours", async () => {
    const { client, tables } = world({ played: 0 });
    expect(await selectNextGameweekSlots(client, { now: WITHIN_48H })).toBe(1);
    expect((gw10(tables)?.match_1_selection as { method: string }).method).toBe(
      "headline-v5",
    );
    expect(tables.sync_log.length).toBe(0);
  });

  it("falls back when standings are missing, within 48 hours", async () => {
    const { client, tables } = world({ standings: false });
    expect(await selectNextGameweekSlots(client, { now: MORE_THAN_48H })).toBe(
      0,
    );
    expect(await selectNextGameweekSlots(client, { now: WITHIN_48H })).toBe(1);
    expect(gw10(tables)?.match_1_id).toBe(OLD_RULE_PICK);
    expect((gw10(tables)?.match_1_selection as { method: string }).method).toBe(
      "fallback",
    );
    expect(tables.sync_log.length).toBe(1);
  });

  it("an update that loses the race to another run writes nothing and logs nothing (D10)", async () => {
    let raced = false;
    const { client, tables } = world(
      { startRatings: null },
      {
        onSelect: (table) => {
          // After the already-selected check: another run lands its pick.
          if (table !== "seasons" || raced) return;
          raced = true;
          const i = tables.gameweeks.findIndex((g) => g.id === "gw-c1-10");
          tables.gameweeks[i] = { ...tables.gameweeks[i], match_1_id: "taken" };
        },
      },
    );
    tables.gameweeks.push(
      gameweek({ id: "gw-c1-10", number: 10, match_1_id: null }),
    );

    expect(await selectNextGameweekSlots(client, { now: MORE_THAN_48H })).toBe(
      0,
    );
    expect(gw10(tables)?.match_1_id).toBe("taken");
    expect(tables.sync_log.length).toBe(0);
  });

  it("simulates once per pass and gives two competitions due together the same Headline (D11)", async () => {
    const { client, tables } = world({ competitions: ["c1", "c2"] });
    expect(
      await selectNextGameweekSlots(client, {
        now: MORE_THAN_48H,
        random: () => 0,
      }),
    ).toBe(2);
    expect(vi.mocked(simulateSeason)).toHaveBeenCalledTimes(1);
    expect(gw10(tables, "c1")?.match_1_id).toBe(TITLE_DECIDER);
    expect(gw10(tables, "c2")?.match_1_id).toBe(TITLE_DECIDER);
  });
});
