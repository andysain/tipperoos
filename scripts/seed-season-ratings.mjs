// Seed script for issue #234 / ADR 0014 D4: writes the current season's
// `seasons.start_ratings` ({teams.id: Elo}) for the Headline method. Warms
// Elo up over the three previous PL seasons the football-data free tier
// serves: every club starts at 1500 in season Y-3, each season's results are
// folded in, and at each boundary every club regresses 20% towards 1500 and a
// promoted club starts at the mean of the relegated clubs (scripts/lib/elo.mjs
// rollSeason). Run once per environment per season -- NOT part of the sync job.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... FOOTBALL_DATA_API_KEY=... node scripts/seed-season-ratings.mjs [--force]
//
// Idempotent: always prints the ratings table; if start_ratings is already
// set it exits without writing unless --force is passed.

import { createClient } from "@supabase/supabase-js";
import {
  requireEnv,
  createFootballDataClient,
} from "./lib/football-data-client.mjs";
import { START_RATING, foldRatings, rollSeason } from "./lib/elo.mjs";

const FOOTBALL_DATA_API_KEY = requireEnv("FOOTBALL_DATA_API_KEY");
const SUPABASE_URL = requireEnv("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
const PROVIDER_NAME = "football-data.org";
const WARM_UP_SEASONS = 3;
const PL_CLUBS = 20;
const PL_MATCHES = 380;
const FORCE = process.argv.includes("--force");

const fetchFromFootballData = createFootballDataClient(FOOTBALL_DATA_API_KEY);

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

// Finished PL results for one season, keyed by football-data team id as a
// string (teams.provider_team_id is text).
async function fetchSeasonResults(year) {
  const resp = await fetchFromFootballData(
    `/competitions/PL/matches?season=${year}`,
  );
  const finished = resp.matches.filter(
    (m) =>
      m.status === "FINISHED" &&
      m.score?.fullTime?.home != null &&
      m.score?.fullTime?.away != null,
  );
  const clubIds = [
    ...new Set(
      resp.matches.flatMap((m) => [
        String(m.homeTeam.id),
        String(m.awayTeam.id),
      ]),
    ),
  ];
  if (clubIds.length !== PL_CLUBS || finished.length !== PL_MATCHES) {
    throw new Error(
      `Season ${year}: expected 20 clubs and 380 finished matches, got ${clubIds.length} and ${finished.length}.`,
    );
  }
  return {
    clubIds,
    results: finished.map((m) => ({
      homeId: String(m.homeTeam.id),
      awayId: String(m.awayTeam.id),
      homeGoals: m.score.fullTime.home,
      awayGoals: m.score.fullTime.away,
      kickoffTime: m.utcDate,
      providerMatchId: String(m.id),
    })),
  };
}

async function main() {
  const { data: seasons, error: seasonError } = await supabase
    .from("seasons")
    .select("id, label, start_date, start_ratings")
    .eq("is_current", true)
    .order("start_date");
  if (seasonError) throw seasonError;
  if (seasons.length !== 1) {
    throw new Error(
      `Expected exactly one current season, found ${seasons.length}.`,
    );
  }
  const season = seasons[0];
  const year = Number(season.start_date.slice(0, 4));

  // This season's clubs: the distinct teams of its fixtures.
  const { data: matches, error: matchesError } = await supabase
    .from("matches")
    .select("team_a_id, team_b_id")
    .eq("season_id", season.id)
    .order("provider_match_id");
  if (matchesError) throw matchesError;
  const currentTeamIds = [
    ...new Set(matches.flatMap((m) => [m.team_a_id, m.team_b_id])),
  ];
  const { data: teams, error: teamsError } = await supabase
    .from("teams")
    .select("id, name, provider_team_id")
    .eq("provider_name", PROVIDER_NAME)
    .in("id", currentTeamIds)
    .order("name");
  if (teamsError) throw teamsError;
  if (currentTeamIds.length !== PL_CLUBS || teams.length !== PL_CLUBS) {
    throw new Error(
      `Expected 20 current clubs with teams rows, got ${currentTeamIds.length} clubs and ${teams.length} rows.`,
    );
  }
  const currentClubIds = teams.map((t) => t.provider_team_id);

  // Warm-up: Y-3, Y-2, Y-1 (football-data's season param is the start year).
  let ratings = null;
  for (let y = year - WARM_UP_SEASONS; y < year; y++) {
    const { clubIds, results } = await fetchSeasonResults(y);
    ratings = ratings
      ? rollSeason(ratings, clubIds)
      : Object.fromEntries(clubIds.map((id) => [id, START_RATING]));
    ratings = foldRatings(ratings, results);
    console.log(
      `Folded ${y}/${String(y + 1).slice(2)}: ${results.length} results.`,
    );
  }
  const lastSeasonClubs = new Set(Object.keys(ratings));
  ratings = rollSeason(ratings, currentClubIds);

  const rows = teams
    .map((t) => ({
      id: t.id,
      name: t.name,
      rating: Math.round(ratings[t.provider_team_id] * 10) / 10,
      promoted: !lastSeasonClubs.has(t.provider_team_id),
    }))
    .sort((a, b) => b.rating - a.rating);
  console.log(`\nStart ratings for ${season.label ?? year}:`);
  for (const r of rows) {
    console.log(
      `  ${r.name.padEnd(24)} ${r.rating.toFixed(1)}${r.promoted ? "  (promoted)" : ""}`,
    );
  }

  if (season.start_ratings && !FORCE) {
    console.log(
      "\nAlready seeded -- re-run with --force to overwrite. Nothing written.",
    );
    return;
  }
  const startRatings = Object.fromEntries(rows.map((r) => [r.id, r.rating]));
  const { error: writeError } = await supabase
    .from("seasons")
    .update({ start_ratings: startRatings })
    .eq("id", season.id);
  if (writeError) throw writeError;
  console.log(`\nWrote start_ratings for ${rows.length} clubs.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
