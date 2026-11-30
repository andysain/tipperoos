"""Fused rivalry model: stakes (statistician) + events (narrative) + memory and structure (network).

Only results and league positions go in, for every Football League season in tiers 1-4 since 1888/89.
Prizes, all stable across eras: the title (top flight), promotion and the play-offs (tiers 2-4, play-offs
from 1986/87), relegation, and the table itself (bragging rights: finishing above the other club, worth more
the nearer the top or bottom the places are). Lower divisions count LOWER_TIER_WEIGHT as much and mainly
matter through heritage: clubs arrive in the top flight with the rivalries they built below it.
Facts taken from the data, not tuned: points for a win (2 before 1981/82, then 3), point deductions
(from their date), promotion and relegation places (clubs that actually went up or down), and Elo carried
across all four tiers so promoted clubs arrive rated.

1. STAKES. Elo ratings plus Monte Carlo of the rest of the season at 38 checkpoints. For each prize a
   pair's contest = -4 * Cov(both end in the zone): 1 = a coin-flip race for one slot, ~0 = a runaway
   or chasing different things.
2. EVENTS. Bonuses on top of the stakes: an overtake between checkpoints, and head-to-heads scaled by
   how far the actual result moved the pair's odds (read from the same simulations, conditional on
   that result, so no extra tuning and no contamination from other matches).
3. RELATIVE RACES. Each prize's season scores are divided by that prize's typical best race, so a
   great relegation fight can outrank a dull title race; the title still counts somewhat more.
4. GRIEVANCE. The odds one side cost the other in their meetings (title chance lost, relegation
   chance added), e.g. Villa 2-0 at Arsenal in April 2024. It feeds heritage, not the race score.
5. ALTERNATION. A pair whose finishing order flips from one season to the next (e.g. champions and
   runners-up swapping) earns a bonus, most for close finishes near the top or bottom. One-sided pairs never flip.
6. MEMORY + STRUCTURE. Race score + grievance fade across seasons (over-time view, heritage). Optional
   club-size dampening divides by each club's per-season rivalry strength, excluding the pair itself.

Outputs (next to this script):
  season_scores.csv  one row per pair in the same division (Tier, Division): race score, grievance, heritage (faded
                     past race + grievance, shown separately, never added in), over_time, rank_in_season
  match_scores.csv   one row per league match: potency going in (stakes x lateness + heritage),
                     impact of the result on both teams' odds of each prize, harm each side suffered
  odds.csv           one row per club per checkpoint: P(title/promotion/play-offs/relegation), points, position

Run: .venv/bin/python rivals_fused.py   (~3 min)
"""
import json
import os
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

PARQUET = Path(os.environ.get("RIVALS_PARQUET", "/Users/andy/Documents/Work/Projects/scratchpad/parquet"))  # source data lives outside this repo
OUT = Path(__file__).parent / "data"  # gitignored
FIRST_SEASON = "1888/1889"
PL_START = "1992/1993"
K, HFA, START, REGRESS = 20, 60, 1500, 0.2
N_SIMS = 2000
CHECKPOINTS = 38
RATING_NOISE = 40  # per-sim strength noise so forecasts aren't overconfident
ZONE_WEIGHT = {"title": 1.0, "cl": 0.6, "europe": 0.3, "promotion": 1.0, "playoff": 0.5, "relegation": 0.75, "table": 0.5}  # applied after relative scaling
LOWER_TIER_WEIGHT = 0.5  # a race in tiers 2-4 counts this much of the same race in the top flight
PLAYOFFS_FROM = "1986/1987"  # tiers 2-4: the last promotion place goes to a 4-club play-off
TABLE_EDGE = 1.0  # a place swapped at the very top/bottom is worth (1 + EDGE)^2 times one in mid-table
OVERTAKE_BONUS = 1.0  # a checkpoint where the pair swapped places counts double
H2H_WEIGHT = 3.0  # a head-to-head counts as 3 checkpoints of that race, times (1 + odds swing)
HISTORY_WEIGHT = 0.5  # how much heritage adds to a match's potency (saturating, max +0.5)
MEMORY = 0.5  # share of last season's rivalry carried forward (half-life 1 season)
GRIEVANCE_WEIGHT = 0.5  # in heritage: a season's biggest grudge counts half as much as its biggest race
DAMPENING = {"none": 0.0, "partial": 0.5}  # exponent on club strength: score / (s_a * s_b) ** (alpha / 2)
ALTERNATION = 0.5  # a 1st/2nd swap between consecutive seasons adds ~this to the season's score
MIN_SEASONS_TOGETHER = 5  # for "main rival" lists, so one-off races don't count as a club's rival
rng = np.random.default_rng(1)
t0 = time.time()


def outcome_probs(r_home, r_away):
    """Home win and draw probabilities from an Elo gap. Draws peak (30%) for evenly matched sides."""
    e = 1 / (1 + 10 ** (-(r_home - r_away + HFA) / 400))
    p_draw = 0.3 * (1 - (2 * e - 1) ** 2)
    return e - p_draw / 2, p_draw


def simulate(teams, pts, gd, ratings, remaining, win_pts):
    """Final rank (0 = champion) per sim per team, shape (N_SIMS, n_teams), and each remaining
    fixture's simulated outcome (0 home win, 1 draw, 2 away win), shape (N_SIMS, n_remaining)."""
    idx = {t: i for i, t in enumerate(teams)}
    h = np.array([idx[x] for x, _ in remaining], dtype=int)
    a = np.array([idx[y] for _, y in remaining], dtype=int)
    r = np.array([ratings[t] for t in teams]) + rng.normal(0, RATING_NOISE, (N_SIMS, len(teams)))
    final = np.tile(pts + gd * 1e-3, (N_SIMS, 1)) + rng.random((N_SIMS, len(teams))) * 1e-6
    outcome = np.zeros((N_SIMS, len(remaining)), dtype=np.int8)
    if len(remaining):
        p_home, p_draw = outcome_probs(r[:, h], r[:, a])
        u = rng.random(p_home.shape)
        outcome = np.where(u < p_home, 0, np.where(u < p_home + p_draw, 1, 2)).astype(np.int8)
        home_pts = np.choose(outcome, [win_pts, 1, 0])
        away_pts = np.choose(outcome, [0, 1, win_pts])
        eye = np.eye(len(teams))
        final += home_pts @ eye[h] + away_pts @ eye[a]  # shortcut: sim GD not tracked, ties break on current GD
    return (-final).argsort(1).argsort(1), outcome


def contest(in_zone):
    """-4 * covariance of zone indicators across sims: 1 = a coin-flip race for one slot."""
    x = in_zone - in_zone.mean(0)
    return -4 * (x.T @ x) / len(x)


def table_value(ranks, n_teams):
    """Final position on a 0 (top) .. 1 (bottom) scale, steeper near both ends so places there matter more."""
    u = 2 * ranks / (n_teams - 1) - 1
    return (u + TABLE_EDGE * u ** 3 / 3) / (2 + 2 * TABLE_EDGE / 3) + 0.5


assert abs(contest(np.array([[1.0, 0.0], [0.0, 1.0]] * 50))[0, 1] - 1) < 1e-9  # two-horse 50/50 race = 1
_v = table_value(np.arange(21), 21)
assert _v[0] == 0 and abs(_v[-1] - 1) < 1e-12 and np.all(np.diff(_v) > 0)
assert abs((_v[1] - _v[0]) / (_v[11] - _v[10]) - (1 + TABLE_EDGE)) < 0.15  # edge places worth ~(1 + EDGE)x in value

# --- Data: tiers 1-4, point deductions, short names ---
games = pd.read_parquet(PARQUET / "EnglandLeagueResults.parquet", engine="pyarrow")
_season = games[games.Tier == 1].Season.max()
_fd = OUT / f"fd_{_season[:4]}.json"
if _fd.exists():  # top up the season in progress with finished results the parquet doesn't have yet
    nm = lambda t: t["name"] if t["name"] == "AFC Bournemouth" else t["name"].removesuffix(" FC").removesuffix(" AFC")
    have = set(zip(games.Season, games.HomeTeam, games.AwayTeam))
    extra = pd.DataFrame([dict(Date=x["utcDate"][:10], Season=_season, HomeTeam=nm(x["homeTeam"]), AwayTeam=nm(x["awayTeam"]),
                               Score=f'{x["score"]["fullTime"]["home"]}-{x["score"]["fullTime"]["away"]}',
                               hGoal=x["score"]["fullTime"]["home"], aGoal=x["score"]["fullTime"]["away"], Division="Premier League", Tier=1,
                               Result="H" if x["score"]["fullTime"]["home"] > x["score"]["fullTime"]["away"] else "A" if x["score"]["fullTime"]["home"] < x["score"]["fullTime"]["away"] else "D")
                          for x in json.load(open(_fd))["matches"] if x["status"] == "FINISHED"])
    extra = extra[[k not in have for k in zip(extra.Season, extra.HomeTeam, extra.AwayTeam)]]
    known = set(games[(games.Tier == 1) & (games.Season == _season)].HomeTeam)
    assert set(extra.HomeTeam) | set(extra.AwayTeam) <= known, set(extra.HomeTeam) - known
    games = pd.concat([games, extra.astype(games.dtypes.to_dict())], ignore_index=True)
    print(f"added {len(extra)} finished {_season} results from {_fd.name}")
games = games.sort_values(["Date", "Tier", "HomeTeam"]).reset_index(drop=True)
CURRENT_SEASON = games[games.Tier == 1].Season.max()  # in progress: in-season view only, left out of peak and all-time
all_seasons = sorted(games.Season.unique())
tier_in = {(s, t): tr for s, t, tr in games[["Season", "HomeTeam", "Tier"]].drop_duplicates().itertuples(index=False)}
league_members = {k: set(g.HomeTeam) | set(g.AwayTeam) for k, g in games.groupby(["Season", "Tier", "Division"])}
# promotion and relegation places = clubs that actually went up or down (next season's tier; gone from the league = down)
up_down = {}
for (s, tr, dv), teams in league_members.items():
    if s != CURRENT_SEASON:
        nxt = [tier_in.get((all_seasons[all_seasons.index(s) + 1], t), 99) for t in teams]
        up_down[s, tr, dv] = (sum(x < tr for x in nxt), sum(x > tr for x in nxt))
for (s, tr, dv) in league_members:  # the season in progress assumes last season's counts for its tier
    if s == CURRENT_SEASON:
        up_down[s, tr, dv] = next(v for (ps, pt, _), v in up_down.items() if ps == all_seasons[-2] and pt == tr)
deductions = pd.read_parquet(PARQUET / "EnglishTeamPointDeductions.parquet")
deductions = {k: list(zip(g.Date.astype(str), g.Pts_deducted)) for k, g in deductions.groupby(["Season", "Team"])}
SHORT = pd.read_parquet(PARQUET / "EnglishTeamActivePeriods.parquet").set_index("Team").ShortName.to_dict()
SHORT.update({"Middlesbrough": "Boro", "Southampton": "Southampton", "West Bromwich Albion": "West Brom"})


def round_checkpoints(season, g):
    """Top flight with real matchdays (data/fd_<year>.json): one snapshot per round, taken when selection would run —
    the start of the round's main window (first kickoff after the previous round's median kickoff + 1 day)."""
    f = OUT / f"fd_{season[:4]}.json"
    if not f.exists():
        return None
    fx = pd.DataFrame([(x["matchday"], x["utcDate"]) for x in json.load(open(f))["matches"]], columns=["gw", "utc"])
    fx["utc"] = pd.to_datetime(fx.utc).dt.tz_convert(None)
    med = fx.groupby("gw").utc.median()
    dates = pd.to_datetime(g.Date).values
    out = set()
    for gw, grp in fx.groupby("gw"):
        start = grp.utc[grp.utc > med.get(gw - 1, pd.Timestamp.min) + pd.Timedelta(days=1)].min()
        out.add(int((dates < np.datetime64(start.normalize())).sum()))  # matches played before that day
    return out


def tier_w(tier):
    """Lower divisions count less towards rivalry than the top flight."""
    return np.where(np.asarray(tier) == 1, 1.0, LOWER_TIER_WEIGHT)


# --- 1 + 2. Stakes and events, season by season, every division ---
ratings = {}
prev_tier = {}
zone_rows, match_rows, odds_rows, upcoming_rows = [], [], [], []
lateness = (np.arange(1, CHECKPOINTS + 1) / CHECKPOINTS) ** 2  # late-season weeks count most
PRIZES = ["title", "cl", "europe", "promotion", "playoff", "relegation"]  # probabilities, reported in odds.csv
for season, sm in games.groupby("Season", sort=True):
    # Elo carries across tiers; each tier regresses towards its own mean. Clubs new to the league start
    # at the average of the clubs that dropped out of it last season (a rating earned from results)
    tier_of = dict(zip(sm.HomeTeam, sm.Tier))
    dropped = [ratings[t] for t in prev_tier if t not in tier_of]
    for tier in sorted(set(tier_of.values())):
        clubs = [t for t, x in tier_of.items() if x == tier]
        known = [ratings[t] for t in clubs if t in ratings]
        mean = np.mean(known) if known else START
        for t in clubs:
            ratings[t] = ratings[t] * (1 - REGRESS) + mean * REGRESS if t in ratings else (np.mean(dropped) if dropped else START)
    prev_tier = tier_of

    N_SIMS = 10000 if season >= "2024/2025" else 2000  # extra precision only where the headline backtest reads it
    win_pts = 2 if season < "1981/1982" else 3
    leagues = {}
    for (tier, div), g in sm.groupby(["Tier", "Division"]):
        teams = sorted(league_members[season, tier, div])
        n = len(teams)
        n_up, n_down = up_down[season, tier, div]
        # shortcut: 1986/87-87/88 play-offs also took a club from the division above; treated as the usual 4 places
        playoff = tier > 1 and season >= PLAYOFFS_FROM and n_up >= 2
        zl = (["title", "cl", "europe"] if tier == 1 else ["promotion"] * (n_up > 0) + ["playoff"] * playoff) + ["relegation"] * (n_down > 0) + ["table"]
        leagues[tier, div] = SimpleNamespace(
            tier=tier, div=div, teams=teams, idx={t: i for i, t in enumerate(teams)}, n=n, n_auto=n_up - playoff,
            playoff=playoff, n_down=n_down, zones=zl, track=season >= FIRST_SEASON and (len(g) == n * (n - 1) or season == CURRENT_SEASON),
            checkpoints=(tier == 1 and round_checkpoints(season, g)) or {int(round(k * n * (n - 1) / CHECKPOINTS)) for k in range(CHECKPOINTS)},
            pts=dict.fromkeys(teams, 0), gd=dict.fromkeys(teams, 0), gf=dict.fromkeys(teams, 0), played=set(),
            pending=sorted((d, t, p) for t in teams for d, p in deductions.get((season, t), [])),
            snaps=[], h2h=[], i=0, last_date=None)
    for m in sm.itertuples(index=False):
        lg = leagues[m.Tier, m.Division]
        teams, n = lg.teams, lg.n
        while lg.pending and lg.pending[0][0] <= m.Date:
            _, t, p = lg.pending.pop(0)
            lg.pts[t] -= p  # negative = points given back on appeal
        if lg.track and lg.i in lg.checkpoints:
            remaining = [(x, y) for x in teams for y in teams if x != y and (x, y) not in lg.played]
            p, g = np.array([lg.pts[t] for t in teams], float), np.array([lg.gd[t] for t in teams], float)
            ranks, outcome = simulate(teams, p, g, ratings, remaining, win_pts)
            in_zone = {"title": ranks == 0, "cl": ranks < 4, "europe": ranks < 6, "promotion": ranks < lg.n_auto,
                       "playoff": (ranks >= lg.n_auto) & (ranks < lg.n_auto + 4),
                       "relegation": ranks >= n - lg.n_down, "table": table_value(ranks, n).astype(np.float32)}
            in_zone = {z: in_zone[z] for z in lg.zones}
            position = (-(p + g * 1e-3)).argsort().argsort()
            lg.snaps.append(({z: contest(v.astype(float)) for z, v in in_zone.items()}, in_zone, position,
                             outcome, {f: c for c, f in enumerate(remaining)}))
            odds_rows += [(season, lg.tier, lg.div, len(lg.snaps), m.Date, t,
                           *(in_zone[z][:, j].mean() if z in in_zone else 0.0 for z in PRIZES), p[j], position[j] + 1, ratings[t])
                          for j, t in enumerate(teams)]
        if lg.track and lg.snaps:
            lg.h2h.append((len(lg.snaps) - 1, lg.idx[m.HomeTeam], lg.idx[m.AwayTeam], m))
        score = 1.0 if m.hGoal > m.aGoal else 0.5 if m.hGoal == m.aGoal else 0.0
        lg.pts[m.HomeTeam] += win_pts if score == 1 else score == 0.5
        lg.pts[m.AwayTeam] += win_pts if score == 0 else score == 0.5
        lg.gd[m.HomeTeam] += m.hGoal - m.aGoal
        lg.gd[m.AwayTeam] += m.aGoal - m.hGoal
        lg.gf[m.HomeTeam] += m.hGoal
        lg.gf[m.AwayTeam] += m.aGoal
        lg.played.add((m.HomeTeam, m.AwayTeam))
        lg.i += 1
        lg.last_date = m.Date
        rh, ra = ratings[m.HomeTeam], ratings[m.AwayTeam]
        e = 1 / (1 + 10 ** (-(rh - ra + HFA) / 400))
        delta = K * (1 + np.log1p(abs(m.hGoal - m.aGoal))) * (score - e)
        ratings[m.HomeTeam], ratings[m.AwayTeam] = rh + delta, ra - delta

    if season == CURRENT_SEASON:  # the next round isn't played yet: score every unplayed fixture from a snapshot after the latest results
        for lg in leagues.values():
            if lg.tier != 1 or not lg.track:
                continue
            teams, n = lg.teams, lg.n
            remaining = [(x, y) for x in teams for y in teams if x != y and (x, y) not in lg.played]
            p, g = np.array([lg.pts[t] for t in teams], float), np.array([lg.gd[t] for t in teams], float)
            ranks, outcome = simulate(teams, p, g, ratings, remaining, win_pts)
            in_zone = {"title": ranks == 0, "cl": ranks < 4, "europe": ranks < 6, "relegation": ranks >= n - lg.n_down}
            position = (-(p + g * 1e-3)).argsort().argsort()
            ck = len(lg.snaps) + 1
            odds_rows += [(season, lg.tier, lg.div, ck, lg.last_date, t, *(in_zone[z][:, j].mean() if z in in_zone else 0.0 for z in PRIZES),
                           p[j], position[j] + 1, ratings[t]) for j, t in enumerate(teams)]
            cont = {z: contest(v.astype(float)) for z, v in in_zone.items()}
            pz = {z: v.mean(0) for z, v in in_zone.items()}
            c0, N = np.sqrt(2 / np.pi), len(outcome)
            for col, (x, y) in enumerate(remaining):
                result = outcome[:, col]
                n_o = [max(int((result == o).sum()), 1) for o in range(3)]
                d = {o: {z: (v[result == o].mean(0) - pz[z]) if (result == o).any() else np.zeros(n) for z, v in in_zone.items()} for o in range(3)}
                row = {"Season": season, "HomeTeam": x, "AwayTeam": y, "checkpoint": ck}
                for z in in_zone:  # same quantities as the played-match columns in match_scores.csv
                    row[f"ride_all_{z}"] = sum((result == o).mean() * np.abs(d[o][z]).sum() for o in range(3))
                    row[f"ride_floor_{z}"] = sum(n_o[o] / N * (c0 * np.sqrt(pz[z] * (1 - pz[z]) * max(1 / n_o[o] - 1 / N, 0))).sum() for o in range(3))
                    row[f"range_all_{z}"] = np.abs(d[0][z] - d[2][z]).sum()
                    row[f"range_floor_{z}"] = (c0 * np.sqrt(pz[z] * (1 - pz[z]) * (1 / n_o[0] + 1 / n_o[2]))).sum()
                    row[f"contest_{z}"] = cont[z][lg.idx[x], lg.idx[y]]
                upcoming_rows.append(row)

    for lg in leagues.values():
        if not lg.track or not lg.snaps:
            continue
        teams, n, snaps, pts, gd, gf = lg.teams, lg.n, lg.snaps, lg.pts, lg.gd, lg.gf
        # full time: the real final table (deductions included) and the clubs that actually went up or down
        if season != CURRENT_SEASON:
            for _, t, p in lg.pending:
                pts[t] -= p
            ga = {t: gf[t] - gd[t] for t in teams}
            # tie-break: goal average before 1976/77, goal difference after
            tiebreak = (lambda t: gf[t] / max(ga[t], 1)) if season < "1976/1977" else (lambda t: gd[t])
            final_order = sorted(teams, key=lambda t: (pts[t], tiebreak(t), gf[t]), reverse=True)
            nxt = all_seasons[all_seasons.index(season) + 1]
            odds_rows += [(season, lg.tier, lg.div, len(snaps) + 1, lg.last_date, t, float(lg.tier == 1 and t == final_order[0]), float(lg.tier == 1 and final_order.index(t) < 4), float(lg.tier == 1 and final_order.index(t) < 6),
                           float(tier_in.get((nxt, t), 99) < lg.tier), float(lg.playoff and lg.n_auto <= final_order.index(t) < lg.n_auto + 4),
                           float(tier_in.get((nxt, t), 99) > lg.tier), pts[t], final_order.index(t) + 1, ratings[t]) for t in teams]

        # how each result moved the odds: P(zone | actual result) - P(zone), from the checkpoint's own simulations
        # shortcut: uses the checkpoint just before the match, so other results since then aren't in the table yet
        moved, riding, riding_z, riding_all, floor_all, range_all, range_floor = [], [], [], [], [], [], []
        for k, a, b, m in lg.h2h:
            _, in_zone, _, outcome, fixture_col = snaps[k]
            result = outcome[:, fixture_col[(teams[a], teams[b])]]
            actual = 0 if m.hGoal > m.aGoal else 1 if m.hGoal == m.aGoal else 2
            swing_if = {}
            for o in range(3):
                given = result == o
                swing_if[o] = ({z: ind[given].mean(0) - ind.mean(0) for z, ind in in_zone.items()} if given.any()
                               else {z: np.zeros(n) for z in in_zone})
            moved.append(swing_if[actual])
            # what was riding on it: expected swing in both teams' odds over the possible results
            # table value isn't a probability, so it stays out of riding and impact (both read as odds)
            riding.append(sum((result == o).mean() * sum(abs(d[z][a]) + abs(d[z][b]) for z in d if z != "table") for o, d in swing_if.items()))
            riding_z.append({z: sum((result == o).mean() * (abs(d[z][a]) + abs(d[z][b])) for o, d in swing_if.items()) for z in in_zone if z != "table"})
            # league-wide: expected swing in EVERY club's chance of the prize, so a result that decides a third club's fate counts
            riding_all.append({z: sum((result == o).mean() * np.abs(d[z]).sum() for o, d in swing_if.items()) for z in in_zone if z != "table"})
            # noise floor of those sums (E|sampling noise| per club, assuming no true swing) and the win-v-loss range:
            # range = Σ clubs |P(prize | home win) − P(prize | away win)|, what rides on the result however likely it is
            N, n_o = len(result), [max(int((result == o).sum()), 1) for o in range(3)]
            pz = {z: ind.mean(0) for z, ind in in_zone.items() if z != "table"}
            c = np.sqrt(2 / np.pi)
            floor_all.append({z: sum(n_o[o] / N * (c * np.sqrt(pz[z] * (1 - pz[z]) * max(1 / n_o[o] - 1 / N, 0))).sum() for o in range(3)) for z in pz})
            range_all.append({z: np.abs(swing_if[0][z] - swing_if[2][z]).sum() for z in pz})
            range_floor.append({z: (c * np.sqrt(pz[z] * (1 - pz[z]) * (1 / n_o[0] + 1 / n_o[2]))).sum() for z in pz})

        ii, jj = np.triu_indices(n, 1)
        for zone in lg.zones:
            total = np.zeros((n, n))
            so_far = []  # race built up through each checkpoint (stakes and overtakes, no head-to-head bonus)
            for k, (c, _, pos, _, _) in enumerate(snaps):
                swapped = np.zeros_like(c[zone]) if k == 0 else np.sign(pos[:, None] - pos[None, :]) != np.sign(snaps[k - 1][2][:, None] - snaps[k - 1][2][None, :])
                total += lateness[k] * c[zone].clip(0) * (1 + OVERTAKE_BONUS * swapped)
                so_far.append(total[ii, jj].copy())
            pair_col = {(a, b): c for c, (a, b) in enumerate(zip(ii, jj))}
            for (k, a, b, m), dp, ride, rz, ra, fa, rg, rf in zip(lg.h2h, moved, riding, riding_z, riding_all, floor_all, range_all, range_floor):
                swing = abs(dp[zone][a] - dp[zone][b])  # change in the pair's odds gap caused by this result
                stake = snaps[k][0][zone][a, b].clip(0)
                bonus = H2H_WEIGHT * lateness[k] * stake * (1 + swing)
                total[a, b] += bonus
                total[b, a] += bonus
                impact = abs(dp[zone][a]) + abs(dp[zone][b]) if zone != "table" else 0.0  # how much the result moved both teams' odds of this prize
                # harm: odds a team lost to this result (title, promotion or play-off chance down; relegation chance or table position worse)
                sign = -1 if zone in ("title", "cl", "europe", "promotion", "playoff") else 1
                harm_home, harm_away = max(0, sign * dp[zone][a]), max(0, sign * dp[zone][b])
                match_rows.append((season, lg.tier, lg.div, m.Date, m.HomeTeam, m.AwayTeam, m.hGoal, m.aGoal, teams[min(a, b)], teams[max(a, b)],
                                   k + 1, zone, stake, swing, impact, harm_home, harm_away, ride, dp[zone][a], dp[zone][b],
                                   so_far[k][pair_col[min(a, b), max(a, b)]], rz.get(zone, 0.0), ra.get(zone, 0.0), fa.get(zone, 0.0), rg.get(zone, 0.0), rf.get(zone, 0.0)))
            zone_rows += [(season, lg.tier, lg.div, zone, teams[a], teams[b], total[a, b] / lateness.sum()) for a, b in zip(ii, jj) if total[a, b] > 1e-4]
    print(f"{season} done ({time.time() - t0:.0f}s)", end="\r", flush=True)

LEAGUE = ["Season", "Tier", "Division"]
zones = pd.DataFrame(zone_rows, columns=LEAGUE + ["zone", "Team_a", "Team_b", "raw"])
odds = pd.DataFrame(odds_rows, columns=LEAGUE + ["checkpoint", "Date", "Team"] + [f"p_{z}" for z in PRIZES] + ["points", "position", "elo"])
odds.round(4).to_csv(OUT / "odds.csv", index=False)

# --- 3. Relative races: divide each prize by its typical best race (median of each season's top pair),
# the top flight and the lower divisions each against their own, then lower divisions down-weighted ---
finished_zones = zones[zones.Season != CURRENT_SEASON]
reference = finished_zones.groupby([finished_zones.Tier == 1, "zone", "Season"]).raw.max().groupby(level=[0, 1]).median()
reference.index.names = ["top", "zone"]
assert (reference > 0).all(), reference
if upcoming_rows:  # unplayed fixtures of the season in progress, on the same scales as match_scores.csv
    up = pd.DataFrame(upcoming_rows)
    for z in ["title", "cl", "europe", "relegation"]:
        up[f"stake_{z}"] = up[f"contest_{z}"].clip(lower=0) * ZONE_WEIGHT[z] / reference[(True, z)]
    up.round(5).to_csv(OUT / "upcoming.csv", index=False)


def scale(df):
    """Race-score units for a prize's raw values: / typical best race x prize weight x division weight."""
    ref = reference.reindex(pd.MultiIndex.from_arrays([df.Tier == 1, df.zone])).values
    return df.zone.map(ZONE_WEIGHT).values / ref * tier_w(df.Tier)


zones["score"] = zones.raw * scale(zones)
PAIR = ["Team_a", "Team_b"]
race = zones.pivot_table(index=["Season"] + PAIR, columns="zone", values="score", aggfunc="sum", fill_value=0)


# --- 5. Alternation: finishing order flipped since the previous season, both seasons close finishes ---
def duel(pa, pb, n):
    """How much a final table pitted two clubs together: 1 = adjacent at the very top or bottom, 1/4 in mid-table."""
    u = (pa + pb - 2) / (n - 1) - 1
    return ((1 + TABLE_EDGE * u ** 2) / (1 + TABLE_EDGE)) ** 2 / abs(pa - pb)


assert duel(1, 2, 20) > 0.85 and abs(duel(10, 11, 20) - 0.25) < 0.01 and abs(duel(1, 3, 20) - duel(1, 2, 20) / 2) < 0.1
final_pos = odds[odds.Season != CURRENT_SEASON].sort_values("checkpoint").groupby(LEAGUE + ["Team"]).position.last()
last, alt_rows = {}, []
for (season, tier, _), pos in final_pos.groupby(level=LEAGUE):
    pos, si = pos.droplevel([0, 1, 2]), all_seasons.index(season)
    teams, n = sorted(pos.index), len(pos)
    for i, a in enumerate(teams):
        for b in teams[i + 1:]:
            above, d = pos[a] < pos[b], duel(pos[a], pos[b], n)
            prev = last.get((a, b))
            if prev and prev[0] == si - 1 and prev[1] == tier and prev[2] != above:  # same division both seasons
                alt_rows.append((season, a, b, ALTERNATION * tier_w(tier) * np.sqrt(d * prev[3])))
            last[a, b] = (si, tier, above, d)
alternation = pd.DataFrame(alt_rows, columns=["Season"] + PAIR + ["alternation"]).set_index(["Season"] + PAIR)
race = race.join(alternation, how="outer").fillna(0)

# --- Match scores (part 1): stakes, impact and grievance per match ---
match_zone = pd.DataFrame(match_rows, columns=LEAGUE + ["Date", "HomeTeam", "AwayTeam", "hGoal", "aGoal"] + PAIR
                          + ["checkpoint", "zone", "stake", "swing", "impact", "harm_home", "harm_away", "riding", "move_home", "move_away", "so_far", "ride_zone", "ride_all", "ride_floor", "range_all", "range_floor"])
units = scale(match_zone)
match_zone["stake"] *= units
match_zone["so_far"] *= units / lateness.sum()
match_key = LEAGUE + ["Date", "HomeTeam", "AwayTeam", "hGoal", "aGoal"] + PAIR + ["checkpoint"]
matches_out = match_zone.groupby(match_key).agg(stakes=("stake", "sum"), swing=("swing", "max"), impact=("impact", "sum"),
                                                harm_home=("harm_home", "sum"), harm_away=("harm_away", "sum"),
                                                riding=("riding", "first"), so_far=("so_far", "sum")).reset_index()
matches_out["grievance"] = matches_out.harm_home + matches_out.harm_away  # odds one side cost the other
matches_out["zone"] = match_zone.loc[match_zone.groupby(match_key).stake.idxmax()].zone.values
# harm and signed odds moves split by prize, so a result can be described as "knocked 19% off X's title odds"
by_prize = match_zone.pivot_table(index=match_key, columns="zone", values=["harm_home", "harm_away", "move_home", "move_away", "stake", "ride_zone", "ride_all", "ride_floor", "range_all", "range_floor"],
                                  aggfunc="sum", fill_value=0)
by_prize.columns = [f"{side}_{zone}" for side, zone in by_prize.columns]
matches_out = matches_out.merge(by_prize.reset_index(), on=match_key, how="left")

# grievance on the race scale: divided by the top flight's typical biggest pair-season grievance, like the prizes
season_grievance = matches_out.groupby(["Season"] + PAIR).grievance.sum()
top_grievance = matches_out[(matches_out.Tier == 1) & (matches_out.Season != CURRENT_SEASON)].groupby(["Season"] + PAIR).grievance.sum()
grievance_reference = top_grievance.groupby("Season").max().median()
assert grievance_reference > 0
pair_tier = matches_out.groupby(["Season"] + PAIR).Tier.first()

# --- Heritage: faded race score + grievance from past seasons (results only, never added into the race score) ---
rivalry_grid = (race.sum(axis=1).add(GRIEVANCE_WEIGHT * season_grievance * tier_w(pair_tier) / grievance_reference, fill_value=0)
                .unstack("Season", fill_value=0))
over = rivalry_grid.copy()
for prev, cur in zip(rivalry_grid.columns, rivalry_grid.columns[1:]):
    over[cur] = rivalry_grid[cur] + MEMORY * over[prev]
heritage = (MEMORY * over.shift(1, axis=1).fillna(0)).stack().rename("heritage").reset_index()

# --- Match scores (part 2): rivalry going in and potency ---
matches_out = matches_out.sort_values(["Date", "HomeTeam"])
# grievance from this pair's earlier meetings this season (not the current match: potency is pre-match)
matches_out["grievance_so_far"] = (matches_out.groupby(["Season"] + PAIR).grievance.cumsum() - matches_out.grievance) \
    * GRIEVANCE_WEIGHT * tier_w(matches_out.Tier) / grievance_reference
matches_out = matches_out.merge(heritage, on=["Season"] + PAIR, how="left").fillna({"heritage": 0})
matches_out["rivalry_before"] = matches_out.heritage + matches_out.so_far + matches_out.grievance_so_far
saturated = matches_out.rivalry_before / (1 + matches_out.rivalry_before)  # tends to 1 for big rivalries
matches_out["potency"] = lateness[matches_out.checkpoint - 1] * matches_out.stakes + HISTORY_WEIGHT * saturated
matches_out.loc[matches_out.stakes < 0.01, "zone"] = "heritage"  # nothing at stake, potency is all heritage
for col in ["potency", "impact", "riding"]:  # percentiles within each tier, so the top flight's stay comparable
    matches_out[f"{col}_pct"] = 100 * matches_out.groupby("Tier")[col].rank(pct=True)
matches_out = matches_out.sort_values(["Date", "HomeTeam"])
assert len(matches_out) == len(matches_out.drop_duplicates(["Date", "HomeTeam", "AwayTeam"]))
matches_out.round(4).to_csv(OUT / "match_scores.csv", index=False)

# --- Season scores: every pair of clubs in the same division that season ---
clubs = pd.concat([matches_out[LEAGUE + ["HomeTeam"]].rename(columns={"HomeTeam": "club"}),
                   matches_out[LEAGUE + ["AwayTeam"]].rename(columns={"AwayTeam": "club"})]).drop_duplicates()
met = clubs.merge(clubs, on=LEAGUE).query("club_x < club_y").rename(columns={"club_x": "Team_a", "club_y": "Team_b"})
assert (met.groupby(LEAGUE).size() == clubs.groupby(LEAGUE).size().map(lambda n: n * (n - 1) // 2)).all()
season_scores = (met.merge(race.reset_index(), on=["Season"] + PAIR, how="left")
                 .merge(heritage, on=["Season"] + PAIR, how="left")
                 .merge(season_grievance.reset_index(), on=["Season"] + PAIR, how="left")
                 .fillna(0))
zone_cols = list(ZONE_WEIGHT)
season_scores["score"] = season_scores[zone_cols + ["alternation"]].sum(axis=1)
# the prize the pair mostly raced for; a real race for a prize (>= 0.1) beats the table, which also peaks at the ends
races = ["title", "promotion", "playoff", "relegation"]
prize = season_scores[races].idxmax(axis=1).where(season_scores[races].max(axis=1) >= 0.1, "table")
season_scores["zone"] = prize.where(season_scores.score > 0, "none")
season_scores = season_scores.merge(over.stack().rename("over_time").reset_index(), on=["Season"] + PAIR, how="left")
season_scores["pair"] = season_scores.Team_a + " v " + season_scores.Team_b
season_scores["rank_in_season"] = season_scores.groupby(LEAGUE).score.rank(ascending=False, method="min").astype(int)
season_scores["in_progress"] = season_scores.Season == CURRENT_SEASON
season_scores.round(4).to_csv(OUT / "season_scores.csv", index=False)
top_flight = season_scores[season_scores.Tier == 1]
finished = top_flight[top_flight.Season != CURRENT_SEASON]

# --- 4. Club-size dampening ---
club_seasons = clubs[clubs.Tier == 1].club.value_counts()


def dampen(score, alpha, seasons=None):
    """score: Series indexed by (Team_a, Team_b). Divide by each club's per-season rivalry strength,
    leaving out the pair's own score, then rescale so top = 100."""
    total = pd.concat([score.groupby(level=0).sum(), score.groupby(level=1).sum()]).groupby(level=0).sum()
    a_club, b_club = score.index.get_level_values(0), score.index.get_level_values(1)
    per = (lambda c: seasons.reindex(c).values) if seasons is not None else (lambda c: 1)
    a = (total.reindex(a_club).values - score.values) / per(a_club)
    b = (total.reindex(b_club).values - score.values) / per(b_club)
    out = score / np.maximum(a * b, 1e-9) ** (alpha / 2)
    return 100 * out / out.max()


def label(index):
    return [f"{a} v {b}" for a, b in index]


pd.set_option("display.width", 220)
short = lambda s: " v ".join(SHORT.get(t, t) for t in s.split(" v "))
ZONE_TAG = {"cl": "C", "europe": "E", "title": "T", "promotion": "P", "playoff": "O", "relegation": "R", "table": "B", "heritage": "H", "none": "-"}


def match_line(r):
    return (f"{str(r.Date)[:10]}  {SHORT.get(r.HomeTeam, r.HomeTeam):>12s} {r.hGoal}-{r.aGoal} {SHORT.get(r.AwayTeam, r.AwayTeam):12s}"
            f"  potency {r.potency:4.2f}  impact {r.impact:4.2f}  grievance {r.grievance:4.2f}  {ZONE_TAG[r.zone]}")


# ALL-TIME: Premier League era and all top-flight history
for era, rows in [("PREMIER LEAGUE ERA", finished[finished.Season >= PL_START]), ("ALL TOP-FLIGHT HISTORY", finished)]:
    alltime = rows.groupby(PAIR).score.sum()
    print(f"\n=== ALL-TIME, {era} (finished seasons; 100 = top pair) ===")
    cols = {}
    for name, alpha in DAMPENING.items():
        top15 = dampen(alltime, alpha, club_seasons).nlargest(15)
        cols[f"{name} dampening"] = [f"{short(p):26s} {v:5.0f}" for p, v in zip(label(top15.index), top15.values)]
    print(pd.DataFrame(cols, index=range(1, 16)).to_string())

print("\n=== PEAK: strongest single seasons, all history (T = title race, R = relegation race, B = bragging rights) ===")
for _, r in finished.sort_values("score", ascending=False).drop_duplicates("pair").head(15).iterrows():
    print(f"  {short(r.pair):28s} {r.Season}  {r.score:4.2f}  {ZONE_TAG[r.zone]}")

done = matches_out[(matches_out.Season != CURRENT_SEASON) & (matches_out.Tier == 1)]
for title, col in [("MOST POTENT MATCHES (going in)", "potency"), ("MOST RIDING ON IT (expected swing)", "riding"),
                   ("BIGGEST IMPACT RESULTS", "impact"),
                   ("BIGGEST GRUDGE MATCHES (odds one side cost the other)", "grievance")]:
    print(f"\n=== {title}, all history ===")
    for _, r in done.nlargest(10, col).iterrows():
        print("  " + match_line(r))

print("\n=== CHECKS ===")
print("  1996/97 relegated (bottom 3 of final table):",
      odds[(odds.Season == "1996/1997") & (odds.Tier == 1)].groupby("Team").points.last().nsmallest(4).to_dict())
for date, home in [("2012-04-30", "Manchester City"), ("2014-04-27", "Liverpool"), ("2024-04-14", "Arsenal"), ("2010-04-03", "Manchester United")]:
    for _, r in matches_out[(matches_out.Date.astype(str).str.startswith(date)) & (matches_out.HomeTeam == home)].iterrows():
        print("  " + match_line(r))

print("\n=== OVER TIME: top 3 rivalries each season since 1980 (decayed, memory %.1f) ===" % MEMORY)
for s, g in top_flight[top_flight.Season >= "1980/1981"].groupby("Season"):
    print(f"{s}{'*' if s == CURRENT_SEASON else ' '}  " + " | ".join(short(p) for p in g.nlargest(3, "over_time").pair))

print(f"\nRuntime {time.time() - t0:.0f}s; seasons simulated: {season_scores.Season.nunique()}; "
      f"prize references (top flight?, prize): {reference.round(3).to_dict()}; grievance reference {grievance_reference:.3f}")
