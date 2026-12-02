# Tipperoos

A private Premier League tipping competition. Each Gameweek, a small number of Fixtures are opened for prediction; Players score points for accurate scorelines and climb a season-long leaderboard.

## Language

**Fixture**:
One of the 380 seeded matches in the season, whether or not it's ever opened for tipping.
_Avoid_: Match (too generic — overloaded with Tipped Match)

**Tipped Match**:
A Fixture selected for player predictions in a given Gameweek. Exactly two per Gameweek (Match 1 and Match 2).
_Avoid_: Open Match, Selected Match

**Match 1**:
The Tipped Match auto-selected each Gameweek as the **Headline** — the Fixture with the most riding on it that could still go either way, written with a one-line reason (see `docs/adr/0014-headline-by-stakes-and-closeness.md`). If that method can't run, it falls back, visibly, to ADR 0006's original rule: the Fixture whose two clubs have the best average league position.
_Avoid_: Marquee match, Star Match (the first is broadcast jargon for a ten-year-old; the second hints at a deferred feature `docs/in-app-help-spec.md` says not to hint at). Both are fine casually and in ADRs — 0006 uses "marquee" throughout — just not on screen.

**Match 2**:
The Tipped Match auto-selected as the **Random** — an equal-chance draw from the Gameweek's remaining Fixtures.
_Avoid_: Random Pick. "Pick" is a Player's scoreline everywhere else in the app, so "Random Pick" reads as a randomly-chosen scoreline, which is the opposite of what it is.

**Headline** / **Random**:
The player-facing names for how each slot was chosen, shown on the Tipped Match card and on the reveal. They exist because nothing is player-chosen any more, so the card has to answer "why these two fixtures?" itself.

Renamed 2026-08-21 from **Top Matchup** / **Random Pick**. The pair now describes the same thing about both slots — _how each was chosen_ — where before Match 1 was named for its quality and Match 2 for its selection method. Both are also shorter, which the card's eyebrow row needed. The internal identifiers (`top_matchup`, `random_pick`, `match_1`, `match_2`) are unchanged: they are sourced meaning, not display copy.

**Pick Reveal** / **Picks Record**:
The two surfaces that show picks after they lock, at `/gameweek/[n]` and
`/picks/[playerId]`. Together they are what earlier documents call the
**Match Centre** — which is not a destination in this product but the Pick
Board's past tense (`docs/adr/0013-match-centre-tense-and-axes.md` D1), so
there is no Match Centre tab and no Match Centre route.
_Avoid_: Match Centre as the name of a screen. It survives as a useful
shorthand for "the two reveal surfaces" in conversation and in older ADRs.

**Picker**:
_Deferred, not in the current product._ The Player who would choose Match 2, determined by the previous Gameweek's Standings Snapshot. Superseded for the initial launch by auto-selection (`docs/adr/0006-auto-selected-tipped-matches.md`); the term is retained because the mechanic and its `gameweeks` columns are reserved for a possible return.
_Avoid_: Loser, Last place (fine in casual conversation, but Picker is the domain term)

**Pick Board**:
The app's home surface at `/` — the two Tipped Match cards for the current Gameweek, plus the Player's own standing and last week's outcome. The Pick Board _is_ home; there is no hub in front of it (`docs/adr/0007-home-surface-and-pick-entry.md`).
_Avoid_: Dashboard, Home screen (Pick Board says what it's for)

**Gameweek**:
A round of the Premier League season. The unit against which exactly two Tipped Matches and one Standings Snapshot are attached.
_Avoid_: Round, Week

**Gameweek Score**:
The points a Player earned in one specific Gameweek, from that Gameweek's Tipped Matches only. Distinct from Season Total.

**Match Score**:
The points one Player earned on one Tipped Match: 0–7, drawn from `{0, 1, 3, 4, 5, 7}`. A pure function of that Player's own Pick and the match's authoritative result — it never reads other Players' Picks or their ranking. See `CLAUDE.md` → _Scoring_.

**Wrong Way Round**:
A Pick that names the exact scoreline with the sides swapped (called 2–1, it finished 1–2). Worth +1, and mutually exclusive with every other scoring term by construction. Can never occur on a draw.
_Avoid_: Reversed, Flipped (both read as an admin action on a result, not a Player's outcome)

**Streak**:
A Player's run of consecutive right-result Tipped Matches in kickoff order, across Gameweeks. A Wrong Way Round or a missing Pick ends it; a Voided Match is skipped. Carried as **current** and the season's **best**, for humans only. A current Streak of 5 or more shows a 🔥 badge on the leaderboard (issue #217, `docs/adr/0012-leaderboard-view.md` D10).
_Avoid_: Hot streak, Form (the old app's analytics pages, which stay out of scope)

**Gameweek wrap**:
A few awards about the last snapshotted Gameweek, shown on the leaderboard's Season tab: Tipper of the Week, Top of the Hill, On Fire, Rocket, Streak Snapped and Furthest Off. Only awards that actually happened that week appear, never more than four, and Bots never win one. Derived on every request and stored nowhere (issue #218). The Competition Admin also sees every award that fired, uncapped, on `/admin` as copyable plain text, plus an admin-only **No picks** list that is never copied (issue #219).
_Avoid_: Recap (already means the Pick Board's own-week summary)

**Award mark**:
An emoji that celebrates something a Player achieved, such as the Streak's 🔥 or a Gameweek wrap award. The third emoji tier, alongside the Player's own emoji and 🤖 for Bots. Never chrome or state (`docs/DESIGN_SYSTEM.md` → _Icons_).

**Benchmark Line**:
The Median Bot's Season Total, treated as a bar to clear rather than a rival to beat — Bots can't win. Beating the crowd's own consensus over a full season is the app's one comparison that reflects skill rather than luck. **This is a conceptual framing, not a rendered feature**: the leaderboard gives the Median Bot no special visual treatment (`docs/adr/0012-leaderboard-view.md` D6). It sits in its true list position by points, tagged as a Bot and carrying no rank, so whether you're above or below it is answerable at a glance without a bespoke benchmark line to design, explain and keep correct. Revisit once a season of real data shows where players actually land relative to it.

**Season Total**:
A Player's cumulative points across all Gameweeks played so far. Shown alongside **points-per-Gameweek-played**, so a Late Joiner or a Player who missed Gameweeks isn't visually buried by a total covering weeks they weren't in.

**Season Standing**:
A Player's rank by Season Total, as of a given Gameweek. Worst standing = highest rank number (closest to the bottom of the table), not lowest — this was the Picker tiebreak's second signal, and remains the leaderboard's ordering. **Two bases exist deliberately**: `standings_snapshots.season_standing` ranks _all_ Players including Bots (it's a full-roster historical record), while every Player-facing surface — the leaderboard and the Pick Board's stats strip — ranks **humans only**, since a Bot can't win and a rank counting them answers a question nobody asks (`docs/adr/0012-leaderboard-view.md` D12). Rank movement is computed by re-ranking the stored `season_total` values on the humans-only basis, never by reading the stored standing.
_Avoid_: Position (ambiguous — reads as "best" as easily as "worst")

**Standings Snapshot**:
The recorded Season Total and Season Standing for every Player, captured once per Gameweek starting at Gameweek 1. No longer a prerequisite for opening a Gameweek now that the Picker is deferred, but still required for the leaderboard and for the Pick Board's own standing display.

**Voided Match**:
A Tipped Match postponed _after_ its picks have locked. Scores nobody, permanently — no reroll, no substitute.

**Skipped Slot**:
A Match 1 or Match 2 slot left empty for a Gameweek because its Fixture was postponed _before_ picks locked. No replacement Fixture is selected; that Gameweek simply runs with one Tipped Match instead of two.
_Avoid_: Void, Voided Match (reserved for the post-lock case — the rules and player-facing meaning differ)

**Competition**:
A private group of Players tipping independently against each other on the same real Premier League season. Two Competitions may tip the same Fixtures/Gameweeks (they share the same underlying football facts) but never share Players, Picks, Scores, or a Season Winner. Exactly one exists today; see `docs/adr/0004-multi-competition-foundational-scope.md` for the foundational schema work enabling a second.

**Player**:
A participant in exactly one Competition. A Bot is a Player with `is_bot = true`, not a separate concept — it has picks, scores, and a Standings Snapshot like any other Player.

**Competition Admin**:
A Player (`is_admin = true`) with exactly one elevated write capability, scoped to their own Competition: resetting another Player's PIN (and, once they exist, administering that Competition's settings — e.g. a lockout duration). No elevated read visibility — bound by the same pre-lock pick-hiding rules as any other Player. Unlike the old single-tier "Admin" concept, does **not** correct match results or kickoff times (see Superadmin) — and is therefore eligible for their own Competition's Season Winner, since PIN resets can't influence scoring. Exactly one per Competition, assigned when the Competition is created.
_Avoid_: Admin alone (ambiguous now that the role is split — always say Competition Admin or Superadmin).

**Superadmin**:
A documented role, deliberately not built yet: a Player with cross-Competition match-result/kickoff-time correction rights — the only capability that would ever span every Competition, since Fixtures/Matches are shared, global facts with no Competition of their own. Would never partake in any Competition's gameplay (a pure administrative role) and would be excluded from every Competition's login roster via a separate gate. Not needed while one person administers every Competition that exists — see `docs/adr/0004-multi-competition-foundational-scope.md` decision 6. Match-result correction is, for now, a development-team database action, not an in-app capability at all.

**Season Winner**:
The Player with the highest Season Total at season end, within one Competition. Eligible pool excludes every Bot and (if it's ever built) a Superadmin; a Competition Admin **is** eligible, and so is a Late Joiner (reversed 2026-08-16 — see _Late Joiner_). **No Bot can be Season Winner** — Bots are there for fun and intrigue only, so the Season Winner is always a person (see `docs/adr/0009-match-scoring-formula-and-title-eligibility.md`).

**Late Joiner**:
A Player who signs up after Gameweek 1 has begun. **Eligible for Season Winner** (joining late is a handicap, not an advantage — fewer scored Gameweeks means a lower cumulative total already), so they appear on the season leaderboard exactly like any other Player, with no de-emphasis. **Not eligible to win the Table Prediction title**, where joining late _is_ an advantage (submitting after results exist), and they appear on that leaderboard visually de-emphasised. May submit Predict the Table at any time after joining, or skip it — both optional, unlike the mandatory pre-season capture for on-time Players. Sits outside the Bold Call process entirely.

**Table Prediction**:
A Player's full 20-team finishing-order prediction for the season, captured by sorting teams into Table Bands. Submitted once during onboarding, re-submittable any number of times until the end of 31 August 2026 in Australia/Sydney, then locked at the exclusive UTC cutoff `2026-08-31T14:00:00Z`. Optional for a Late Joiner, who is identified by joining after Gameweek 1's first kickoff and remains unrestricted.

**Table Band**:
One of 8 fixed groupings of final Premier League position, used to score a Table Prediction: Champion (1), Runners Up (2), Champions League (3–5), Europe (6–8), Mid Table (9–11), Lower Table (12–14), Relegation Battle (15–17), Relegated (18–20). A team's predicted Table Band is compared against its actual Table Band to score points; the order of teams within a Band carries no scoring weight. See `docs/adr/0011-predict-the-table-capture-v2.md` for the Runners Up split (Bands were previously 7, with Champions League starting at position 2).

**Table Prediction Score**:
A standalone points total (max 200) earned from a Table Prediction, recomputed continuously against current Premier League standings. Three components: Placement (5/2/1/0 by Band distance, max 100), Band Bonus (max 85) and Bold Call (max 15). Distinct from Season Total — does not affect Season Winner. Has its own leaderboard and its own title, which a Late Joiner appears on but cannot win.
_Avoid_: assuming this contributes to Season Total — it deliberately doesn't, for now.

**Table Prediction Strip**:
The Pick Board's standing presence for a Player's own Table Prediction. Nudges a Player who hasn't submitted one, then — once submitted — shows the Champion they picked and that club's current league position, for the rest of the season. Shows nothing for a Player who skipped, or who hasn't named a Champion yet; the Predict the Table tab remains the route back in both cases.
_Avoid_: Champion chip, Table banner (the Strip outlives the Champion as its content)

**Band Bonus**:
Points for predicting one Table Band's full membership exactly, in any order within it: 15 for Relegated, 10 for the other seven. A Band can never be over-filled (the capture UI evicts to make room instead); an under-filled Band simply forfeits its bonus rather than being rejected.

**Bold Call**:
A correct placement made by no more than roughly one in 10 eligible players, worth +3; a Player's best 5 count. Competitions with fewer than 10 eligible players still allow one lone correct call, then the threshold grows by one agreement per 10 players. Rewards being right where almost nobody else was, so the score pays for judgement rather than common knowledge. A Late Joiner sits outside the process in both directions — earns none, and counts toward nobody's rarity.
_Avoid_: Bold Pick (collides with Pick, which means a match scoreline)
