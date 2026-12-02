# The Headline is chosen by what rides on it and whether it could go either way

**Status:** accepted 2026-12-01; live in weekly selection from issue #236 (2026-12). ADR 0006's Match 1 rule now runs only as the D8 fallback and for Gameweek 1 (D10).

`docs/adr/0006-auto-selected-tipped-matches.md` chose Match 1 (the **Headline**) as the gameweek's fixture with the best average league position. That rule is cheap and explainable. But it cannot see the things that make a match worth tipping: a title race, a relegation decider, a top-four six-pointer, a leader who cannot afford to slip. It also happily picks a leaders-v-mid-table game that is close to a foregone conclusion. This ADR replaces ADR 0006's Match 1 rule and amends its "When selection runs" section. Everything else in ADR 0006 stands: Match 2 is a uniform random draw, picks are written once, a Skipped Slot works as before, and selection is per competition.

The method came out of offline research in `research/headline-match/` (README, `headline.py`, `model.py`). The research was:

- backtested on 2024/25, 2025/26 and 2026/27 to date, on real football-data.org matchdays;
- stress-tested by three persona reviews, twice (league-purist fan, statistician, broadcaster);
- checked against the owner's calls on specific gameweeks;
- reviewed by two lead-developer passes for fit with this codebase.

Settled with the owner 2026-11-29 to 2026-12-01.

## Current state this builds on (verified, not assumed)

- **`selectNextGameweekSlots`** (`src/lib/gameweeks/select-next.ts`) runs in `sync/matches`' isolated "selection" step on the existing 30-minute cadence (`.github/workflows/sync.yml`, 10:00–23:59 UTC). Today it triggers once the previous gameweek's two Tipped Matches have finished scoring (`isGameweekScoringComplete`, `src/lib/gameweeks/completion.ts`).
  - It loads every fixture with `matchday = next` and passes them all to `selectTopMatchup`, with **no kickoff or status filter on Match 1**. Only `selectMatch2` excludes fixtures that have already kicked off. A fixture brought forward from the next round and already played can become Match 1 today. That bug is fixed under D6.
- **`team_standings`** stores only `position` and `played` (`src/lib/standings/map-standings.ts`). In each cycle `sync/standings` runs _after_ `sync/matches`, so at the moment selection fires the standings can be one result behind.
- **`teams.previous_season_position`** exists and is seeded each season.
- **football-data.org's free tier** serves the current season plus three back. Verified 2026-12-01: 2023/24 returns 380 matches, 2022/23 is refused.
- **The UI already labels Match 1 "Headline"** (`TippedMatchCard.tsx`, `RevealCard.tsx`). The internal identifiers (`match_1`, `top_matchup`) are unchanged.
- **`scripts/seed-gameweek-1-selection.mjs`** selects GW1 using a plain-JS copy of the old rule (`scripts/lib/match-selection.mjs`), kept honest by `scripts/lib/parity.test.ts`.

## Decision

### D1 — The lens: what keeps a tipping competition interesting

The Headline is the fixture with the highest **headline score**: what rides on the result for the league, multiplied by how close the two sides are, plus the quality of the match.

- **Stakes come first.** That's title, top four and relegation, measured across the whole league.
- **Closeness decides whether those stakes make a good tip.** A leaders-v-bottom game with real stakes is still dull to predict.
- **Rivalry only ever amplifies stakes.** It never scores on its own: a derby with nothing riding on it is not a headline.

### D2 — The score, in league places

Each candidate gets a score in league places; higher is better.

```
score     = quality + interest + intrigue + rotation

interest  = K × Σ_prize value × stake × rivalry × closeness                    K = 50
  stake     ½ · expected swing + ¼ · win-v-loss range (D3), noise floor removed
  value     title 1 · relegation 0.8 · top four 0.5
  closeness 1 − |quality-ranking gap| / 12, floored at 0.25
  rivalry   1 + 0.5 · d/(1+d), d = derby bonus (classic 0.5, regional 0.25, minor 0.1)
quality   = −min(average quality-ranking position of the two clubs, 12)
            quality ranking: GW1 = last season's finish (Elo rank for a promoted club),
            blending linearly to ½ live position + ½ Elo rank by GW11
intrigue  = −3 · (1 − closeness)/0.75                           mismatch
            + form: the larger of the two clubs' bonuses (so at most 1.5):
              1.5 for a top-6-rated club on 3+ league defeats, or ≤ 3 pts from its last 5 once it has played 5,
              1.0 for a top-half club on 4+ league wins or ≥ 13 pts from its last 5
            + surprise, up to 2: 0.5 per place a top-7 club sits above its Elo rank, from GW6
rotation  = −1.5 per club per appearance in this competition's previous two Headlines
            −1 per Headline a club has had this season beyond twice its fair share
            (fair share = 2 × rounds so far / 20)
```

- **Ties** break on the better single club, then earliest kickoff, then `Number(provider_match_id)`. That's ADR 0006's order.
- **All constants live in one block** with a method version (`headline-v5`), stored with every selection (D7). The derby list is part of that block (`src/lib/match-selection/score.ts`), keyed by football-data team id.
- **Where this prose and `research/headline-match/headline.py` differ, the Python is the method,** except where noted. It produced the backtested picks (#235). One deliberate exception: the research's points-from-last-5 slump also fired before a club had played 5, so one GW1 defeat counted as a slump. It changed none of the 60 clear-margin backtested picks.
- **These values were tuned by eye** on two and a third seasons. They are expected to move, and a change to any of them is a new method version, not a new ADR.

### D3 — Stakes are measured across the whole league, by simulation

At selection time, the rest of the season is simulated **10,000 times**:

- **Strength:** each club's strength is its Elo rating (D4) plus per-simulation noise (SD 40).
- **Outcomes:** each remaining fixture's result is drawn from the Elo gap: home advantage 60, and a 30% draw peak for evenly matched sides.

For every candidate, the simulations are split by that fixture's result. For each prize, two figures are summed over **all 20 clubs**:

- **expected swing:** how far that club's chance of the prize moves, averaged over the possible results;
- **win-v-loss range:** the gap between that club's chance if the home side wins and if the away side wins.

How each choice was made:

- **Whole league, not just the two clubs playing.** A result that decides a third club's fate counts. For example, 2025/26 GW37 Bournemouth v Man City handed Arsenal the title, and Arsenal weren't playing.
- **Range as well as expected swing.** Expected swing alone undervalues a favourite's must-win game, because the likely result barely moves anything.
- **The noise floor is subtracted** from both figures. Summing absolute sampling noise over 20 clubs otherwise adds about 2.4 places of bias, and the bias varies by fixture.
- **The random seed comes from `(season id, gameweek number)`.**
- **Prizes:**
  - **Title:** finishing 1st.
  - **Top four:** finishing 1st–4th. The guaranteed Champions League places; a fifth place earned by European results isn't known until spring.
  - **Relegation:** finishing 18th–20th.
  - **No Europe prize.** In the research it decided about 1% of picks and carried the most noise.
- **Values are per place, not per race.** Summing every club's change counts places changing hands. Dividing by a prize's number of places would undervalue a top-four race where only one of the four places is genuinely contested.

### D4 — Every input comes from our own database

- **League table:** `team_standings`, extended with `points` and `goal_difference` from the provider's standings. Point deductions therefore come through without being modelled. Positions after the simulation break ties on current goal difference.
  - **Consistency gate:** selection only runs when Σ `played` across `team_standings` is at least 2 × this season's completed matches. "At least", not "equals" (#233): a table that is ahead is never stale, and an awarded match or a missed result would otherwise leave it ahead and fail the gate for the rest of the season. Otherwise it returns 0 and tries again next cycle, 30 minutes later.
  - **Missing gate:** if the gate still fails within 48 hours of the round's first kickoff, selection runs on the standings as they are.
- **Remaining fixtures:** this season's `matches` that aren't completed. Postponed fixtures count as still to be played.
- **Elo:** recalculated at selection time, oldest result first.
  - It starts from `seasons.start_ratings` (jsonb, `{team_id: rating}`) and works through this season's completed results ordered by `kickoff_time`, then `provider_match_id`.
  - Settings: K 20, multiplied by (1 + ln(1 + goal margin)), home advantage 60.
  - No running rating is stored, so a corrected result fixes itself.
  - `start_ratings` is written once per season by a JS seed script. It warms Elo up over the three previous seasons the free tier serves, regresses each club 20% towards the mean at each season boundary, and starts a promoted club at the average rating of the clubs relegated the season before. The per-match update matches the research model. The seeding is deliberately simpler (#234): three PL-only seasons from 1500, and every promoted club at the relegated average. The research warms up over the whole league pyramid from 1888, so its promoted clubs keep their own Championship ratings.
- **Last season's finish:** `teams.previous_season_position`.
- **Form:** league results from `matches`.
- **Derbies:** a constant list in code.
- **Rotation and fatigue:** this competition's own earlier `gameweeks.match_1_id`.

**Rivalry heritage is dropped.** This is the research model's derived history of past races and grievances between two clubs. Removing it changed 0 of 88 backtested picks, and keeping it would need the Python model re-run every summer.

### D5 — Selection runs at the end of the round (amends ADR 0006 "When selection runs")

Selection for round N+1 runs when either condition is met, whichever comes first:

- every round-N fixture that kicks off before round N+1's first kickoff is completed or postponed; or
- it's within 48 hours of round N+1's first kickoff.

For a normal weekend round that means Sunday or Monday night UK time, after the last match, rather than as soon as the two Tipped Matches finish. So Sunday's results now inform the next Headline.

Why the fallback is needed:

- **Rearranged games** keep their original matchday, so "every round-N fixture completed" alone can stall for weeks.
- **`AWARDED` maps to `scheduled`**, so an awarded match would block it forever.
- **Midweek rounds:** with a Tuesday round straight after a Monday game, notice would otherwise be cut to under a day.

The sync cron runs until 23:59 UTC, so late finishes are picked up within 30 minutes.

**Accepted cost:** players get roughly 3–5 days' notice instead of 4–5. On a midweek round they can get as little as 48 hours.

### D6 — Candidates are fixtures that can still be picked

The candidates are round N+1's fixtures that are `scheduled` and not yet pick-locked at the moment of selection (kickoff minus the 5-minute lock window, the same `isMatchLocked` check pick filing uses — refined in #231's decision log D1). The same filtered pool feeds Match 1 and Match 2. That fixes the existing Match 1 bug noted above.

### D7 — Written once, with its reason and an audit trail

- **Same write.** The selection writes `match_1_id`, `match_2_id`, `match_1_reason` and `match_1_selection` in the same insert or update. ADR 0006's write-once rule and the existing D7 "already selected" check (`match_1_id is not null`) are unchanged.
- **`match_1_selection`** (jsonb) is `{ v, seed, top3: [{ fixtureId, score }], method: "headline-v5" | "fallback" }`. It's the only way to answer "why this match?" later: corrected results change Elo, so the pick can't be reproduced afterwards.
- **A retry with unchanged inputs reproduces the same pick.** A retry after inputs change (new standings, a corrected result) may not. That's harmless, because only one write ever lands.

### D8 — Falling back to the old rule is allowed, and always visible

If the new method can't produce a ranking, the runner selects with the old `selectTopMatchup`. That covers: missing `start_ratings`, a non-finite score, an empty ranking, or an exception. In that case it:

- records `method: "fallback"`;
- writes a `sync_log` failure row through the existing `runIsolatedStep` convention.

There's no shadow mode and no feature flag. The fallback is the kill switch, and reverting the go-live PR is the rollback.

### D9 — Players see a one-line reason

`match_1_reason` is a single line built from table facts. The model decides what kind of story it is; the table supplies the words. Examples:

- "Title six-pointer: 1st v 3rd, 3 pts apart"
- "Man City must win or Arsenal are champions" (only when the points arithmetic says so, checked against every club, not just 2nd)
- "Arsenal can clinch the title with a win" (the same check)
- "Leaders Arsenal 5 pts clear"
- "Relegation six-pointer: 16th v 17th, 1 pt apart"
- "Liverpool 4th, level with 5th"
- "Top-four race: 5th v 3rd, 1 pt apart" and "Relegation battle: 17th v 19th, 2 pts apart": both clubs within 2 places of the line and at most 3 pts apart, but not racing each other by the contest test (#246)
- "Fulham 5th, up from 14th last season" and "Sunderland 7th, newly promoted": no race story, a club well above its expected place; only for a club that actually climbed (#246)

A "six-pointer" line needs the two clubs to be racing each other: a raw pair contest of at least 0.114 (title), 0.161 (top four) or 0.148 (relegation). These are the research's scaled `stake ≥ 0.3` expressed without the historical reference values the app doesn't hold (#235).

A zero gap reads "level with …" ("Leaders Arsenal level with 2nd", "Burnley 18th, level with 17th"), never "level on points clear/behind/from safety" as the research printed (#235).

Early in the season the story lines give way to plain positions and points gap ("2nd v 5th, 3 pts apart"): every title line, six-pointers included, until GW13 (a third of the season), and the top-four race and single-club lines until GW9. The top-four six-pointer, which needs the strict contest test, and every relegation line are ungated (#246). A top-four single-club line names the club the prize is in doubt for: the one outside the top four, else the lower one, else the nearer to the line. "N games left" only appears once 10 or fewer remain ("1 game left" in the final round).

Display rules:

- **Story only:** no form, derby, reverse-fixture or "Final day" tags in the UI.
- **Maximum 56 characters, never truncated.** A longer line falls back to "{pos} v {pos}, {gap}". `teams.display_name` short names are used ("Brighton", "Man City"; #246).
- **Kid-friendly copy, no betting language.** "Six-pointer", "relegation" and "champions" are fine.
- **Where it shows:**
  - Headline card on the Pick Board: entry, filed, locked and live states, on its own caption row between the eyebrow and the team rows. The eyebrow is already full at 360px.
  - Reveal card: always.
  - Never on the Random slot, a Skipped Slot, or a gameweek selected before this ADR (null).
- **Settled Pick Board cards** drop it, because the result is the story there.
- **Accepted:** the line is written once and can go slightly out of date if a rearranged midweek result moves the table before kickoff. With end-of-round selection that window is short.

### D10 — Gameweek 1 stays on the old rule

GW1 has no stakes worth simulating and no Headline history. Porting the simulation into the plain-JS seed copy would duplicate it. GW1 stays on `seed-gameweek-1-selection.mjs` and ADR 0006's rule until the 2027/28 season start forces a decision. The likely answer is to let the runner select GW1 when a season has no gameweeks yet.

### D11 — Competitions can diverge, and that's fine

Rotation and fatigue read each competition's own Headline history. Match 2's random draw never feeds into it. Competitions that start together therefore get identical Headlines, and diverge only if their histories differ, for example a competition created mid-season. The simulation is the same for every competition and is computed once per selection pass.

## Evidence

From `research/headline-match/` (method v5, 10,000 simulations, real matchdays):

- **How often it changes the pick:** against ADR 0006's rule it changes 15 of 38 Headlines in 2024/25 and 12 of 38 in 2025/26.
- **It keeps every marquee week checked:** for example 2025/26 GW5 Arsenal v Man City, GW19 Arsenal v Villa, GW31 Spurs v Forest (relegation six-pointer), GW33 Man City v Arsenal and GW37 Bournemouth v Man City.
- **A wider mix of clubs:** the top five clubs take 61% of Headline slots, against 62–64% before the fatigue term. 15–17 clubs headline per season.
- **2026/27 GW13** (scored from the latest results before the round) picks Bournemouth v Brighton ("Top-four six-pointer: 5th v 3rd, 1 pt apart") by 5.5 places over ADR 0006's Brentford v Arsenal.
- **Runtime:** a rough Node benchmark of the simulation runs in about 0.35 s for 20 clubs, 270 remaining fixtures and 10,000 runs. It runs once per gameweek, outside any player request path.

## Considered and rejected

- **Rivalry as an additive "spice" term** (v1–v2). Derbies beat bigger matches, for example the Merseyside derby over Arsenal v Man City in 2025/26 GW5, and spice mostly re-rewarded the big clubs.
- **Pairwise stakes only** (the two clubs racing each other). These miss the leader's must-win game, which was most of every season's run-in.
- **Stakes scaled against each prize's typical best race** (v3). A top-four decider outranked the match that decided the title.
- **Expected swing alone** (v4). It undervalues favourites' must-wins and carries a large noise-floor bias.
- **Valuing prizes per race** (dividing by the number of places). See D3.
- **A Europe prize.** About 1% decisive and the noisiest input.
- **Computing the table from `matches`.** Consistent with the trigger, but it loses point deductions. Kept only as the consistency gate's reference count.
- **Running the Python model as a scheduled batch job.** It brings Python into the delivery path and depends on an external dataset being updated.
- **Shadow mode and a feature flag.** The owner chose to go straight to live; the loud fallback is enough.
- **A tie band.** Within 1 place, prefer quality: it churned 16% of picks for a 2-point stability gain, and the seeded simulation already makes picks reproducible.

## Accepted risks

- **The constants are tuned by eye** and may need moving once a season of live picks exists. The method version is stored per gameweek.
- **The JS Elo warm-up** (three seasons, promoted clubs on the relegated clubs' average) may rate clubs differently from the research model. A one-off comparison runs before go-live.
- **Point deductions** are only as current as the provider's standings.
- **The consistency gate** can hold selection by one or more 30-minute cycles after a round ends.

## Deferred, not settled here

- **GW1** selection for 2027/28 (D10).
- **Validation.** All three persona reviews recommended a vote by the group before kickoff to fit the constants. That's deferred, not dropped.
- **An admin view of `match_1_selection`.** The data is stored; no UI in this milestone.

## Delivery

Milestone **"Headline v5"** (GitHub milestone 13). The branching plan is in the milestone description.

| Issue | What                                                                 | Behaviour change   |
| ----- | -------------------------------------------------------------------- | ------------------ |
| #230  | This ADR + `research/headline-match/`                                | None               |
| #231  | Match 1 excludes kicked-off fixtures (D6)                            | Yes, bug fix       |
| #232  | End-of-round trigger with 48-hour fallback (D5)                      | Yes, timing        |
| #233  | `team_standings` points and goal difference; consistency helper (D4) | Dormant            |
| #234  | `seasons.start_ratings` and Elo seed script (D4)                     | Dormant            |
| #235  | Simulation, scoring and reason modules (D2, D3, D9)                  | Dormant            |
| #236  | Go live in selection: columns, fallback, docs (D7, D8)               | **The switch**     |
| #237  | Reason line on Pick Board and reveal (D9)                            | Visible after #236 |
