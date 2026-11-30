# Headline match research

Offline research into how to choose **Match 1**, the Headline tipped match, each gameweek. The method it produced (v5) was adopted in `docs/adr/0014-headline-by-stakes-and-closeness.md` and is being built in milestone **Headline v5** (issues #230–#237). `headline.py` is the reference implementation for the TypeScript port (#235).

**This is not part of the live app.** CLAUDE.md's "no Python in the live app" rule stands. Nothing here ships, runs on Vercel, or touches Supabase.

## Files

| File                            | What it is                                                                                                                                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model.py`                      | A fork of the owner's rivalry model (`~/Documents/Work/Projects/scratchpad/rivals_fused.py`) with the patches below. It simulates every top-flight season with Elo ratings plus Monte Carlo, and writes `data/`. |
| `headline.py`                   | The v5 Headline method. It backtests 2024/25, 2025/26 and 2026/27 to date on real matchdays.                                                                                                                     |
| `fetch_fixtures.py`             | Fetches a season's fixtures (matchdays, kickoff times, results) from football-data.org into `data/fd_<year>.json`.                                                                                               |
| `headline_v4.py`, `model_v4.py` | The previous version, kept so the v4 numbers in the history below can be reproduced.                                                                                                                             |
| `data/` (gitignored)            | Model outputs (~150 MB) and fixture JSON fetched with our API key.                                                                                                                                               |

Outputs `headline.py` writes to `data/`:

- `headline_picks.csv`: one row per gameweek, giving the v5 pick, today's-rule pick, runner-up, margin and reason.
- `headline_rankings.csv`: every candidate fixture in every gameweek, ranked, with each score component.

## Running it

```bash
cd research/headline-match
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python fetch_fixtures.py 2024 2025 2026   # needs FOOTBALL_DATA_API_KEY (or the repo's .env.local)
.venv/bin/python model.py                           # ~13 min; reads the parquet files (RIVALS_PARQUET to override)
.venv/bin/python headline.py                        # seconds; prints every season, writes the two CSVs
```

Settings can be overridden from the shell, for example `FATIGUE=1.5 CLOSE_DIV=16 .venv/bin/python headline.py`. The available ones are `ROTATION`, `FATIGUE`, `SHARE`, `CLOSE_DIV` and `HERITAGE`.

`model.py` reads its source results from `~/Documents/Work/Projects/scratchpad/parquet`: league results since 1888, point deductions and club names. That data is not in this repo. For the season in progress it tops up the parquet data with finished results from `data/fd_<year>.json`.

### Patches relative to the original model

1. **Per-prize stakes:** `stake_<prize>` columns in `match_scores.csv`.
2. **Elo rating per club per checkpoint:** an `elo` column in `odds.csv`.
3. **Two extra top-flight prizes:** Champions League (top 4) and Europe (top 6).
4. **Expected swing per prize**, for the two clubs playing (`ride_zone_<prize>`) and for every club in the league (`ride_all_<prize>`).
5. **10,000 simulations from 2024/25 onwards.** Earlier seasons use 2,000, since they only feed rivalry history.
6. **One snapshot per round** for seasons with fixture JSON, taken when selection would run.
7. **Noise floor and win-v-loss range:** `ride_floor_<prize>`, `range_all_<prize>` and `range_floor_<prize>`.
8. **The next round's unplayed fixtures:** for the season in progress, a final snapshot after the latest results scores every unplayed fixture (`data/upcoming.csv`). That's how the app chooses, before the round starts.
9. **Finished results from football-data.org** fill in the season in progress where the parquet data hasn't caught up yet.

## The method (v5)

ADR 0014 D2–D3 is the authoritative statement of the method. In short: score = quality + interest + intrigue + rotation, all in league places.

**Interest** is what rides on the result, how close the two sides are, and any derby:

- **Stakes:** title, top four and relegation, measured across the whole league with the noise floor removed.
- **Closeness:** a dull mismatch scores low even if the stakes are big.
- **Derbies:** amplify the stakes, never score on their own.

**Quality** is how good the two sides are, capped so that relegation deciders can headline.

**Intrigue** has three parts:

- a mismatch penalty;
- a form bonus, for a strong side in a slump or a hot streak;
- a surprise-package bonus.

**Rotation** has two penalties:

- a penalty for clubs in either of the previous two Headlines;
- a season fatigue penalty for clubs well past their fair share of Headlines.

**Rivalry heritage is off by default.** That's the model's history of past races and grudges between two clubs. Switching it off changed 0 of 88 backtested picks (ADR 0014 D4). `HERITAGE=1` turns it back on.

Reason lines are built from table facts, for example "Title six-pointer: 1st v 3rd, 3 pts apart", "Man City must win or Arsenal are champions" (only when the arithmetic says so) or "Relegation six-pointer: 16th v 17th, 1 pt apart". The tags this script prints (form, derby, reverse fixture, "Final day") are research-only. The app shows the story alone, capped at 56 characters (ADR 0014 D9).

## How we got here

| Version         | Idea                                                                                                                      | Why it changed                                                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR 0006 (live) | Lowest average league position                                                                                            | Never headlines relegation deciders or the leader's must-win games; ranks promoted clubs 21st early in the season.                                                                                        |
| v1              | Quality, plus late-season six-pointer stakes, plus rivalry "spice"                                                        | The backtest showed change, not improvement. Spice re-rewarded the big clubs, and stakes only fired on 1.6% of picks.                                                                                     |
| v2              | Single-club stakes, spice threshold, Elo early ranking, rotation, surprise                                                | Derbies still beat bigger matches, for example the Merseyside derby over Arsenal v Man City in 2025/26 GW5.                                                                                               |
| v3              | Stakes first; rivalry only amplifies; Champions League and Europe prizes; mismatch penalty                                | Stakes only counted the two clubs playing, and each prize was scaled against its own typical best race, so a top-four decider beat the match that decided the title.                                      |
| v4              | League-wide stakes, valued per prize                                                                                      | Adversarial review: wrong on 11 of the 27 weeks it changed. It buried relegation, scored the leader's routine game like a six-pointer, carried noise-floor bias and leaked results from inside the round. |
| **v5**          | Stakes × closeness; selection-time snapshots; noise-floor correction; win-v-loss range; quality cap; form; season fatigue | Adopted in ADR 0014.                                                                                                                                                                                      |

The owner's calls on 2025/26:

| Week | Owner's call                                                  | v5                                                                                     |
| ---- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| GW1  | Liverpool v Bournemouth                                       | Villa v Newcastle: closeness favours last season's 6th v 5th. The owner accepted this. |
| GW5  | Arsenal v Man City, not the Merseyside derby                  | ✓                                                                                      |
| GW10 | Not Spurs v Chelsea ("a bigger headline, not a better match") | ✓ Man City v Bournemouth (5th v 2nd)                                                   |
| GW37 | Bournemouth v Man City, which handed Arsenal the title        | ✓                                                                                      |

## Findings to keep in mind

- **How often it changes the pick:** against ADR 0006's rule, v5 changes 15 of 38 Headlines in 2024/25 and 12 of 38 in 2025/26.
- **The mix of clubs:** the top five clubs take 61% of Headline slots, and 15–17 clubs headline per season.
- **Marquee weeks:** every marquee week checked is kept.
- **2026/27 GW13:** scored from the latest results before the round, it picks Bournemouth v Brighton ("Top-four six-pointer: 5th v 3rd, 1 pt apart"), 5.5 places ahead of today's rule's Brentford v Arsenal.
- **Simulation noise:** stakes noise per fixture is ±1.5 places at 2,000 simulations and ±0.4 at 10,000. In about a quarter of weeks the winner leads by under one place, which makes them genuine near-ties.
  - The app seeds its random numbers, so picks are reproducible.
  - A 1-place tie band was tested and rejected: it churned 16% of picks for little stability gain.
- **Validation:** comparing historical disagreements can't settle the settings, because roughly 85–190 decided pairs would be needed. The honest test is a vote by the group before kickoff. It's deferred (ADR 0014).
- **Runtime:** a rough Node benchmark of the simulation (20 clubs, 270 remaining fixtures, 10,000 runs) takes about 0.35 s.

## Open questions

1. **Champions League places.** The model uses the guaranteed top four. In both 2024/25 and 2025/26, 5th also qualified through a place earned by English clubs' European results, which isn't known until spring.
2. **Tuned by eye.** The settings were tuned by eye on two and a third seasons, and haven't been re-run on older seasons since v4.
3. **The Elo warm-up.** The app's JS warm-up (#234) may rate clubs differently from `model.py`. That issue includes a one-off comparison.
