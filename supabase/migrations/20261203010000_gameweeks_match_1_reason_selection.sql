-- Issue #236 / ADR 0014 D7: the Headline is written with its one-line reason
-- and an audit record of how it was chosen, in the same write as
-- match_1_id/match_2_id. Both nullable with no default and no backfill:
-- gameweeks selected before Headline v5 (and every fallback reason) stay
-- null, which the UI reads as "no reason line".
alter table gameweeks
  add column match_1_reason text,
  add column match_1_selection jsonb;

comment on column gameweeks.match_1_reason is
  'One-line reason the Headline was chosen (ADR 0014 D9). Null before Headline v5 and on a fallback selection.';
comment on column gameweeks.match_1_selection is
  'How the Headline was chosen: {"v": 1, "seed": <int|null>, "top3": [{"fixtureId", "score"}], "method": "headline-v5" | "fallback"} (ADR 0014 D7, issue #236).';
