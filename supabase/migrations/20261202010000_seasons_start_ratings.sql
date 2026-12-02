-- Issue #234 / ADR 0014 D4: each club's Elo rating at the start of the
-- season, keyed by teams.id. Written once per season by
-- scripts/seed-season-ratings.mjs (warmed over the three previous PL
-- seasons); the Headline method folds this season's completed results onto
-- it at selection time, so no running rating is stored. Nullable: no value
-- until the seed script runs (a default would be wrong data).
alter table seasons
  add column start_ratings jsonb;

comment on column seasons.start_ratings is
  'Club Elo at season start: {"<teams.id uuid>": <rating number>}. Seeded by scripts/seed-season-ratings.mjs (issue #234, ADR 0014 D4).';
