import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  selectTopMatchup,
  selectMatch2,
  chooseRankSource,
  type SelectionFixture,
  type ClubPosition,
  type ClubPlayedCount,
  type RankSource,
} from "@/lib/match-selection/rules";
import { isMatchLocked } from "@/lib/competitions/scope";
import { foldRatings, type EloResult } from "@/lib/match-selection/elo";
import {
  PRIZES,
  remainingFixtures,
  seedFor,
  simulateSeason,
  type SimulationResult,
} from "@/lib/match-selection/simulate";
import {
  METHOD_VERSION,
  formFromResults,
  scoreCandidates,
  type HeadlinePair,
  type ScoreClub,
} from "@/lib/match-selection/score";
import { reasonLine, type ReasonClub } from "@/lib/match-selection/reason";
import { standingsAreCurrent } from "@/lib/standings/standings-are-current";
import { isRoundReadyForSelection, SELECTION_FALLBACK_MS } from "./round-ready";

/**
 * Production wiring for the per-gameweek Tipped Match selection runner
 * (issue #92). Called from `sync/matches`'s route handler on the existing
 * sync cadence -- no schedule of its own. Per docs/adr/0006's "When
 * selection runs" / "Selection is written, not recomputed."
 *
 * D7 (issue #92 decision log): "already selected" for the next gameweek
 * means `match_1_id is not null`, not "both slots set". `selectTopMatchup`
 * only ever returns null when the fixtures pool itself is empty (D8's
 * no-op case, where no row gets written at all); `selectMatch2` legitimately
 * returns null whenever every remaining fixture has already kicked off -- a
 * genuine Skipped Slot (docs/adr/0001), not corruption. So `match_1_id` set
 * + `match_2_id` null is a valid, final, write-once outcome this runner can
 * itself produce.
 *
 * D6: scoped per competition, mirroring #35's bot-generation D4 -- gameweeks
 * is competition-scoped (issue #69 / ADR 0004), matches is global.
 *
 * D1: fixture-to-gameweek grouping comes from `matches.matchday`, populated
 * by `seed-fixtures.mjs` and `sync/matches`'s own update from
 * football-data.org's `matchday` field -- not a second provider call.
 */

// D4. Exported so every reader of team_standings judges "stale" the same
// way (issue #214: the Predict the Table comparison's stale-standings note).
export const LIVE_STANDINGS_STALE_MS = 48 * 60 * 60 * 1000;

interface GameweekRow {
  id: string;
  competition_id: string;
  season_id: string;
  number: number;
  match_1_id: string | null;
  match_2_id: string | null;
  match_1_voided_at: string | null;
  match_2_voided_at: string | null;
}

interface MatchRow {
  id: string;
  team_a_id: string;
  team_b_id: string;
  kickoff_time: string;
  status: string;
  provider_match_id: string;
}

interface TeamStandingsRow {
  team_id: string;
  position: number;
  played: number;
  points: number | null;
  goal_difference: number | null;
  updated_at: string;
}

interface TeamRow {
  id: string;
  display_name: string; // short club name for reason lines (#246 D9)
  provider_team_id: string;
  previous_season_position: number | null;
}

interface SeasonMatchRow {
  id: string;
  team_a_id: string; // home (scripts/seed-fixtures.mjs)
  team_b_id: string;
  kickoff_time: string;
  status: "scheduled" | "completed" | "postponed";
  provider_match_id: string;
  team_a_score: number | null;
  team_b_score: number | null;
}

// ADR 0014 D7: the audit record written with every Headline.
interface HeadlineSelection {
  v: 1;
  seed: number | null;
  top3: { fixtureId: string; score: number }[];
  method: typeof METHOD_VERSION | "fallback";
}

interface Headline {
  match1: SelectionFixture;
  reason: string | null;
  selection: HeadlineSelection;
  fallbackCause: string | null;
}

// Loaded at most once per season per pass, and only once some competition
// is actually due (issue #236 D5) -- most 30-minute cycles never get here.
interface SeasonContext {
  startRatings: Record<string, number> | null;
  matches: SeasonMatchRow[] | null; // loaded only once ratings exist
}

const LEAGUE_SIZE = 20;

interface PassCaches {
  rank: Map<string, RankSourceContext>;
  season: Map<string, SeasonContext>;
  // D6 / ADR 0014 D11: one simulation per (season, gameweek) per pass, shared
  // by every competition due for that gameweek.
  simulation: Map<string, SimulationResult>;
}

export interface SelectNextGameweekSlotsOptions {
  /** Injected for tests; server time otherwise. */
  now?: Date;
  /** Injected for tests; `Math.random` otherwise (see selectMatch2). */
  random?: () => number;
  /**
   * Injected for the scripted-gameweek-simulation harness (issue #92's
   * scope), which runs against shared staging: without this, an unscoped
   * call would also evaluate and potentially write real gameweek rows for
   * whatever other competitions already exist on that project. Production
   * (`sync/matches`) never passes this -- it processes every competition,
   * per D6.
   */
  competitionIds?: string[];
}

/**
 * Resolves each competition's next-gameweek eligibility and rank-source
 * inputs independently, then writes at most one `gameweeks` row per
 * competition per call. Returns the number of gameweeks newly selected
 * (0 means nothing to do this cycle) -- the `done` count `runIsolatedStep`
 * expects.
 */
export async function selectNextGameweekSlots(
  supabase: SupabaseClient,
  options: SelectNextGameweekSlotsOptions = {},
): Promise<number> {
  const now = options.now ?? new Date();

  const competitionIds =
    options.competitionIds ?? (await loadCompetitionIds(supabase));
  if (competitionIds.length === 0) return 0;

  const gameweeksByCompetition = await loadGameweeksByCompetition(
    supabase,
    competitionIds,
  );

  const teamsById = await loadTeams(supabase);
  const caches: PassCaches = {
    rank: new Map(),
    season: new Map(),
    simulation: new Map(),
  };

  let selected = 0;
  for (const competitionId of competitionIds) {
    const gameweeks = gameweeksByCompetition.get(competitionId) ?? [];
    const wrote = await selectForCompetition(
      supabase,
      gameweeks,
      teamsById,
      caches,
      now,
      options.random,
    );
    if (wrote) selected += 1;
  }

  return selected;
}

async function selectForCompetition(
  supabase: SupabaseClient,
  gameweeks: GameweekRow[],
  teamsById: Map<string, TeamRow>,
  caches: PassCaches,
  now: Date,
  random?: () => number,
): Promise<boolean> {
  const withAnySlot = gameweeks.filter(
    (gw) => gw.match_1_id !== null || gw.match_2_id !== null,
  );
  if (withAnySlot.length === 0) return false;

  const latest = withAnySlot.reduce((a, b) => (b.number > a.number ? b : a));

  const nextNumber = latest.number + 1;
  const existing = gameweeks.find(
    (gw) => gw.season_id === latest.season_id && gw.number === nextNumber,
  );
  // D7: already selected iff match_1_id is set -- match_2_id null is a
  // legitimate final Skipped Slot, not "not yet done".
  if (existing && existing.match_1_id !== null) return false;

  const { data: fixtureRows, error: fixturesError } = await supabase
    .from("matches")
    .select("id, team_a_id, team_b_id, kickoff_time, status, provider_match_id")
    .eq("season_id", latest.season_id)
    .eq("matchday", nextNumber);
  if (fixturesError) throw fixturesError;

  // Issue #231 / ADR 0014 D6: only fixtures that can still be picked are
  // candidates, for both slots -- not played, not postponed, not locked.
  const pickable = ((fixtureRows ?? []) as MatchRow[]).filter(
    (m) =>
      m.status === "scheduled" && !isMatchLocked(new Date(m.kickoff_time), now),
  );

  // D8: end of season, matchday not yet synced, or nothing left pickable --
  // clean no-op, not a failure, unlike #89's GW1 seeding where an empty pool
  // is an error.
  if (pickable.length === 0) return false;

  // Issue #232 / ADR 0014 D5: wait for the end of round N (or the 48h
  // fallback), not just its two Tipped Matches. The first kickoff comes from
  // `pickable` (#232 D1) so an already-played brought-forward fixture can't
  // put it in the past and fire the fallback early.
  const nextRoundFirstKickoff = new Date(
    Math.min(...pickable.map((m) => new Date(m.kickoff_time).getTime())),
  );
  const { data: roundRows, error: roundError } = await supabase
    .from("matches")
    .select("kickoff_time, status")
    .eq("season_id", latest.season_id)
    .eq("matchday", latest.number);
  if (roundError) throw roundError;
  const ready = isRoundReadyForSelection({
    roundFixtures: (
      (roundRows ?? []) as Pick<MatchRow, "kickoff_time" | "status">[]
    ).map((m) => ({ status: m.status, kickoffTime: new Date(m.kickoff_time) })),
    nextRoundFirstKickoff,
    now,
  });
  if (!ready) return false;

  const fixtures: SelectionFixture[] = pickable.map((m) => ({
    id: m.id,
    teamAId: m.team_a_id,
    teamBId: m.team_b_id,
    kickoffTime: new Date(m.kickoff_time),
    providerMatchId: m.provider_match_id,
  }));

  const rankContext = await getRankSourceContext(
    supabase,
    latest.season_id,
    caches.rank,
    now,
  );
  const season = await getSeasonContext(
    supabase,
    latest.season_id,
    caches.season,
  );

  const fallback = (cause: string): Headline | null => {
    const teamIds = dedupe(fixtures.flatMap((f) => [f.teamAId, f.teamBId]));
    const match1 = selectTopMatchup({
      fixtures,
      positions: buildPositions(teamIds, rankContext, teamsById),
    });
    // Unreachable given the non-empty fixtures guard above (selectTopMatchup
    // only returns null on an empty pool), kept for defensive symmetry with D8.
    if (!match1) return null;
    return {
      match1,
      reason: null,
      selection: { v: 1, seed: null, top3: [], method: "fallback" },
      fallbackCause: cause,
    };
  };

  let headline: Headline | null;
  if (season.startRatings === null) {
    // #236 D3: waiting can't help -- ratings are seeded by hand.
    headline = fallback("seasons.start_ratings is not seeded");
  } else {
    // A read error here fails the step (logged, retried next cycle) rather
    // than falling back: a blip shouldn't spend the write-once on the old rule.
    const matches = await loadSeasonMatches(supabase, latest.season_id, season);
    // #236 D4 / ADR 0014 D4: the consistency gate, released 48h out.
    const completedCount = matches.filter(
      (m) => m.status === "completed",
    ).length;
    const standingsUsable =
      standingsComplete(rankContext.rows) &&
      standingsAreCurrent(rankContext.rows, completedCount);
    if (
      !standingsUsable &&
      nextRoundFirstKickoff.getTime() - now.getTime() > SELECTION_FALLBACK_MS
    ) {
      return false;
    }
    try {
      headline = selectHeadlineV5({
        seasonId: latest.season_id,
        gameweek: nextNumber,
        fixtures,
        startRatings: season.startRatings,
        matches,
        standings: rankContext.rows,
        teamsById,
        earlierHeadlineIds: gameweeks
          .filter(
            (gw) =>
              gw.season_id === latest.season_id &&
              gw.number < nextNumber &&
              gw.match_1_id !== null,
          )
          .sort((a, b) => a.number - b.number)
          .map((gw) => gw.match_1_id as string),
        simulationCache: caches.simulation,
      });
    } catch (err) {
      // ADR 0014 D8: never fall back silently -- logged below, after the write.
      headline = fallback(err instanceof Error ? err.message : String(err));
    }
  }
  if (!headline) return false;

  const match2 = selectMatch2({
    fixtures,
    match1FixtureId: headline.match1.id,
    now,
    random,
  });

  // ADR 0014 D7: all four columns in one write.
  const row = {
    competition_id: latest.competition_id,
    season_id: latest.season_id,
    number: nextNumber,
    match_1_id: headline.match1.id,
    match_2_id: match2?.id ?? null,
    match_1_reason: headline.reason,
    match_1_selection: headline.selection,
  };

  if (existing) {
    // #236 D10: write-once at the database too -- an overlapping run that
    // got there first leaves 0 rows updated, and this run wrote nothing.
    const { data, error } = await supabase
      .from("gameweeks")
      .update(row)
      .eq("id", existing.id)
      .is("match_1_id", null)
      .select("id");
    if (error) throw error;
    if (!data || data.length === 0) return false;
  } else {
    const { error } = await supabase.from("gameweeks").insert(row);
    if (error) throw error;
  }

  if (headline.fallbackCause !== null) {
    // #236 D2: same row shape as sync/matches' runIsolatedStep. That route
    // still writes its own success row for the pass -- a selection did land.
    const { error } = await supabase.from("sync_log").insert({
      provider_name: "football-data.org",
      sync_type: "selection",
      status: "failure",
      error_message: `headline-v5 fallback: competition ${latest.competition_id}, gameweek ${nextNumber}: ${headline.fallbackCause}`,
    });
    // #236 D2: never throw after the write -- the selection did land, and a
    // throw would make the route report it as failed.
    if (error)
      console.error("selection: fallback sync_log insert failed", error);
  }

  return true;
}

// #236 D8: the simulation modules don't validate their inputs, and
// foldRatings only throws for a club that has played -- so check up front.
function standingsComplete(rows: readonly TeamStandingsRow[]): boolean {
  return (
    rows.length === LEAGUE_SIZE &&
    rows.every((r) => r.points !== null && r.goal_difference !== null)
  );
}

/**
 * ADR 0014 D2-D4, D9: the Headline by stakes and closeness. Throws on any
 * input it can't use; the caller turns that into the D8 fallback.
 */
function selectHeadlineV5(input: {
  seasonId: string;
  gameweek: number;
  fixtures: readonly SelectionFixture[];
  startRatings: Readonly<Record<string, number>>;
  matches: readonly SeasonMatchRow[];
  standings: readonly TeamStandingsRow[];
  teamsById: Map<string, TeamRow>;
  earlierHeadlineIds: readonly string[];
  simulationCache: Map<string, SimulationResult>;
}): Headline {
  const { seasonId, gameweek, fixtures, matches, standings, teamsById } = input;

  if (!standingsComplete(standings)) {
    throw new Error(
      `standings incomplete: ${standings.length} rows, or null points/goal difference`,
    );
  }

  const results: EloResult[] = matches
    .filter(
      (m) =>
        m.status === "completed" &&
        m.team_a_score !== null &&
        m.team_b_score !== null,
    )
    .map((m) => ({
      homeId: m.team_a_id,
      awayId: m.team_b_id,
      homeGoals: m.team_a_score as number,
      awayGoals: m.team_b_score as number,
      kickoffTime: m.kickoff_time,
      providerMatchId: m.provider_match_id,
    }));
  const ratings = foldRatings(input.startRatings, results);

  const unrated = standings.filter((r) => !Number.isFinite(ratings[r.team_id]));
  if (unrated.length > 0) {
    throw new Error(
      `no start rating for team ${unrated.map((r) => r.team_id).join(", ")}`,
    );
  }

  const remaining = remainingFixtures(
    matches.map((m) => ({
      id: m.id,
      homeId: m.team_a_id,
      awayId: m.team_b_id,
      status: m.status,
    })),
  );

  const seed = seedFor(seasonId, gameweek);
  const simKey = `${seasonId}:${gameweek}`;
  let simulation = input.simulationCache.get(simKey);
  if (!simulation) {
    simulation = simulateSeason({
      clubs: standings.map((r) => ({
        teamId: r.team_id,
        points: r.points as number,
        goalDifference: r.goal_difference as number,
        rating: ratings[r.team_id],
      })),
      remaining,
      seed,
    });
    input.simulationCache.set(simKey, simulation);
  }

  const team = (id: string) => {
    const t = teamsById.get(id);
    if (!t) throw new Error(`team ${id} is not in teams`);
    return t;
  };
  const clubs: ScoreClub[] = standings.map((r) => ({
    teamId: r.team_id,
    providerTeamId: team(r.team_id).provider_team_id,
    position: r.position,
    previousPosition: team(r.team_id).previous_season_position,
    rating: ratings[r.team_id],
    form: formFromResults(results, r.team_id),
  }));

  const matchesById = new Map(matches.map((m) => [m.id, m]));
  const earlierHeadlines: HeadlinePair[] = input.earlierHeadlineIds.flatMap(
    (id) => {
      const m = matchesById.get(id);
      return m ? [{ homeId: m.team_a_id, awayId: m.team_b_id }] : [];
    },
  );

  const ranked = scoreCandidates({
    gameweek,
    clubs,
    candidates: fixtures.map((f) => ({
      fixtureId: f.id,
      providerMatchId: f.providerMatchId,
      homeId: f.teamAId,
      awayId: f.teamBId,
      kickoffTime: f.kickoffTime,
    })),
    stakes: simulation.fixtures,
    earlierHeadlines,
  });
  if (ranked.length === 0) throw new Error("empty ranking");
  if (ranked.some((r) => !Number.isFinite(r.score))) {
    throw new Error("non-finite score in ranking");
  }

  const winner = ranked[0];
  const match1 = fixtures.find((f) => f.id === winner.fixtureId);
  if (!match1) throw new Error(`ranked fixture ${winner.fixtureId} not found`);

  const gamesLeft = new Map<string, number>();
  for (const f of remaining) {
    for (const id of [f.homeId, f.awayId]) {
      gamesLeft.set(id, (gamesLeft.get(id) ?? 0) + 1);
    }
  }
  const table: ReasonClub[] = standings.map((r) => ({
    teamId: r.team_id,
    name: team(r.team_id).display_name,
    position: r.position,
    points: r.points as number,
    gamesLeft: gamesLeft.get(r.team_id) ?? 0,
    previousPosition: team(r.team_id).previous_season_position,
  }));
  const stakes = simulation.fixtures[match1.id];
  const reason = reasonLine({
    gameweek,
    table,
    homeId: match1.teamAId,
    awayId: match1.teamBId,
    interest: winner.interest,
    contest: Object.fromEntries(
      PRIZES.map((p) => [p, stakes[p].contest]),
    ) as Record<(typeof PRIZES)[number], number>,
    surprise: winner.surprise,
  });

  return {
    match1,
    reason,
    selection: {
      v: 1,
      seed,
      top3: ranked
        .slice(0, 3)
        .map((r) => ({ fixtureId: r.fixtureId, score: r.score })),
      method: METHOD_VERSION,
    },
    fallbackCause: null,
  };
}

async function getSeasonContext(
  supabase: SupabaseClient,
  seasonId: string,
  cache: Map<string, SeasonContext>,
): Promise<SeasonContext> {
  const cached = cache.get(seasonId);
  if (cached) return cached;

  const { data, error } = await supabase
    .from("seasons")
    .select("start_ratings")
    .eq("id", seasonId)
    .maybeSingle();
  if (error) throw error;

  const context: SeasonContext = {
    startRatings:
      (data?.start_ratings as Record<string, number> | null) ?? null,
    matches: null,
  };
  cache.set(seasonId, context);
  return context;
}

// #236 D5: the season's matches, loaded once per pass and only when v5 can
// run. ADR 0014 D4: Elo folds oldest result first, ties on provider_match_id.
async function loadSeasonMatches(
  supabase: SupabaseClient,
  seasonId: string,
  context: SeasonContext,
): Promise<SeasonMatchRow[]> {
  if (context.matches) return context.matches;
  const { data, error } = await supabase
    .from("matches")
    .select(
      "id, team_a_id, team_b_id, kickoff_time, status, provider_match_id, team_a_score, team_b_score",
    )
    .eq("season_id", seasonId)
    .order("kickoff_time")
    .order("provider_match_id");
  if (error) throw error;
  context.matches = (data ?? []) as SeasonMatchRow[];
  return context.matches;
}

interface RankSourceContext {
  rankSource: RankSource;
  positionByTeamId: Map<string, number>;
  rows: TeamStandingsRow[];
}

async function getRankSourceContext(
  supabase: SupabaseClient,
  seasonId: string,
  cache: Map<string, RankSourceContext>,
  now: Date,
): Promise<RankSourceContext> {
  const cached = cache.get(seasonId);
  if (cached) return cached;

  const { data, error } = await supabase
    .from("team_standings")
    .select("team_id, position, played, points, goal_difference, updated_at")
    .eq("season_id", seasonId)
    .order("position");
  if (error) throw error;

  const rows = (data ?? []) as TeamStandingsRow[];
  const playedCounts: ClubPlayedCount[] = rows.map((r) => ({
    teamId: r.team_id,
    played: r.played,
  }));
  const liveStandingsAvailable =
    rows.length > 0 &&
    rows.every(
      (r) =>
        now.getTime() - new Date(r.updated_at).getTime() <=
        LIVE_STANDINGS_STALE_MS,
    );

  const rankSource = chooseRankSource({ playedCounts, liveStandingsAvailable });
  const positionByTeamId = new Map(rows.map((r) => [r.team_id, r.position]));

  const context: RankSourceContext = { rankSource, positionByTeamId, rows };
  cache.set(seasonId, context);
  return context;
}

function buildPositions(
  teamIds: string[],
  rankContext: RankSourceContext,
  teamsById: Map<string, TeamRow>,
): ClubPosition[] {
  return teamIds.map((teamId) => {
    if (rankContext.rankSource === "live") {
      return {
        teamId,
        position: rankContext.positionByTeamId.get(teamId) ?? null,
      };
    }
    return {
      teamId,
      position: teamsById.get(teamId)?.previous_season_position ?? null,
    };
  });
}

async function loadCompetitionIds(supabase: SupabaseClient): Promise<string[]> {
  const { data, error } = await supabase
    .from("competitions")
    .select("id")
    .order("created_at");
  if (error) throw error;
  return (data ?? []).map((c: { id: string }) => c.id);
}

async function loadGameweeksByCompetition(
  supabase: SupabaseClient,
  competitionIds: string[],
): Promise<Map<string, GameweekRow[]>> {
  const { data, error } = await supabase
    .from("gameweeks")
    .select(
      "id, competition_id, season_id, number, match_1_id, match_2_id, match_1_voided_at, match_2_voided_at",
    )
    .in("competition_id", competitionIds)
    .order("number");
  if (error) throw error;

  const byCompetition = new Map<string, GameweekRow[]>();
  for (const row of (data ?? []) as GameweekRow[]) {
    const bucket = byCompetition.get(row.competition_id) ?? [];
    bucket.push(row);
    byCompetition.set(row.competition_id, bucket);
  }
  return byCompetition;
}

async function loadTeams(
  supabase: SupabaseClient,
): Promise<Map<string, TeamRow>> {
  const { data, error } = await supabase
    .from("teams")
    .select("id, display_name, provider_team_id, previous_season_position");
  if (error) throw error;
  return new Map(((data ?? []) as TeamRow[]).map((t) => [t.id, t]));
}

function dedupe<T>(values: T[]): T[] {
  return [...new Set(values)];
}
