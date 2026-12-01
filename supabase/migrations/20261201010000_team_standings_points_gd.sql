-- Issue #233 / ADR 0014 D4: the provider's official points and goal
-- difference, so the Headline method reads the real table (points deductions
-- included) rather than recomputing it. Nullable: existing rows have no value
-- until the first standings sync after deploy (a default of 0 would be wrong
-- data). No CHECK constraints: a deduction can make points negative, goal
-- difference is legitimately negative, and a failed check would abort the
-- whole standings upsert.
alter table team_standings
  add column points smallint,
  add column goal_difference smallint;
