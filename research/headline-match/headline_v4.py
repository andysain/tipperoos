"""Headline match v4: the league purist's view. Stakes = how much the result moves who wins what, across the WHOLE league.
v4 change: stakes are K × Σ_prize value × expected |change| in every club's chance of that prize (not just the two playing),
in absolute terms (no per-prize relative scaling, no lateness curve — swings are naturally small in August, big in May).

Score in league places (higher = better headline):
  stakes    20·λ·Σ_prize (pair six-pointer S + single-club stake R) × rivalry amplifier
            prizes: title 1, Champions League (top 4) 0.6, relegation 0.75, Europe (top 6) 0.3
            λ = FLOOR + (1−FLOOR)·(GW/38)²  — contenders meeting in August still counts, April counts most
            rivalry amplifier = 1 + AMP·x/(1+x), x = Strong+ heritage (incl. top-four races) + derby bonus
  quality   −avg position (last season → live position and Elo rank, half each, over GW1–10)
  intrigue  −0.5 places per place of quality gap above 6 between the sides; + surprise package (top-7 above Elo rank)
  rotation  −1 per club per appearance in the previous two headlines
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

D = Path(__file__).parent / "data"  # gitignored: model CSVs + football-data.org fixture JSON
MEMORY, GRIEVANCE_WEIGHT, STRONG, HFA = 0.5, 0.5, 0.4, 60
LAM_FLOOR, AMP, MISMATCH, SURPRISE_CAP, ROTATION = 0.25, 0.5, 0.5, 2.0, 1.0
PRIZE_W = {"title": 1.0, "relegation": 0.75, "cl": 0.5, "europe": 0.2}  # what each prize is worth, in title units
K = 50  # places per unit of value-weighted league-wide swing (0.1 of a title moved ≈ 5 places)
HERITAGE_PRIZES = ["title", "cl", "promotion", "playoff", "relegation"]
SEASON_YEAR = {"2024/2025": 2024, "2025/2026": 2025}

DERBIES = {
    ("Arsenal", "Tottenham Hotspur"): (0.5, "North London derby"), ("Everton", "Liverpool"): (0.5, "Merseyside derby"),
    ("Manchester City", "Manchester United"): (0.5, "Manchester derby"), ("Liverpool", "Manchester United"): (0.5, "North-West derby"),
    ("Newcastle United", "Sunderland"): (0.5, "Tyne-Wear derby"),
    ("Chelsea", "Tottenham Hotspur"): (0.25, "London derby"), ("Arsenal", "Chelsea"): (0.25, "London derby"),
    ("Chelsea", "West Ham United"): (0.25, "London derby"), ("Tottenham Hotspur", "West Ham United"): (0.1, "London derby"),
    ("Brentford", "Fulham"): (0.25, "West London derby"), ("Brighton & Hove Albion", "Crystal Palace"): (0.25, "M23 derby"),
    ("Aston Villa", "Wolverhampton Wanderers"): (0.25, "West Midlands derby"), ("Leeds United", "Manchester United"): (0.25, "Roses rivalry"),
    ("Leicester City", "Nottingham Forest"): (0.25, "East Midlands derby"), ("Ipswich Town", "Norwich City"): (0.25, "East Anglian derby"),
}

m = pd.read_csv(D / "match_scores.csv")
odds = pd.read_csv(D / "odds.csv")
ss = pd.read_csv(D / "season_scores.csv")
ZONES = ["title", "cl", "europe", "promotion", "playoff", "relegation"]
for z in ZONES:
    for c in [f"stake_{z}", f"harm_home_{z}", f"harm_away_{z}", f"ride_zone_{z}", f"ride_all_{z}"]:
        if c not in m:
            m[c] = 0.0
    if z not in ss:
        ss[z] = 0.0
m = m.fillna({c: 0 for c in m.columns if c.startswith(("stake_", "harm_", "ride_zone_", "ride_all_"))})
KEY = ["Season", "Team_a", "Team_b"]
last_season = m.Season.max()


def heritage(cols, name):
    """Faded past prize races + grievance between the pair, going into the season."""
    race = ss.set_index(KEY)[cols].sum(axis=1)
    m["g"] = sum(m[f"harm_home_{z}"] + m[f"harm_away_{z}"] for z in cols)
    ref = m[(m.Tier == 1) & (m.Season < last_season)].groupby(KEY).g.sum().groupby("Season").max().median()
    tier = m.groupby(KEY).Tier.first()
    grid = race.add(GRIEVANCE_WEIGHT * m.groupby(KEY).g.sum() * np.where(tier == 1, 1, 0.5) / ref, fill_value=0).unstack("Season", fill_value=0)
    over = grid.copy()
    for prev, cur in zip(grid.columns, grid.columns[1:]):
        over[cur] = grid[cur] + MEMORY * over[prev]
    return (MEMORY * over.shift(1, axis=1).fillna(0)).stack().rename(name)


her = pd.concat([heritage(HERITAGE_PRIZES, "her"), heritage(["title"], "her_title")], axis=1).reset_index()
fin = m[(m.Tier == 1) & (m.Season < last_season)]

rows = []
for season, year in SEASON_YEAR.items():
    for x in json.load(open(D / f"fd_{year}.json"))["matches"]:
        nm = lambda t: t["name"].removesuffix(" FC").replace("Sunderland AFC", "Sunderland")
        rows.append((season, nm(x["homeTeam"]), nm(x["awayTeam"]), x["matchday"], x["utcDate"], x["id"]))
fd = pd.DataFrame(rows, columns=["Season", "HomeTeam", "AwayTeam", "gw", "utc", "fd_id"])
seasons = sys.argv[1:] or list(SEASON_YEAR)
top = fd[fd.Season.isin(seasons)].merge(m[m.Tier == 1], on=["Season", "HomeTeam", "AwayTeam"], how="left", validate="1:1")
assert top.checkpoint.notna().all()
top = top.merge(her, on=KEY, how="left").fillna({"her": 0, "her_title": 0})

o1 = odds[odds.Tier == 1].copy()
o1["elo_rank"] = o1.groupby(["Season", "checkpoint"]).elo.rank(ascending=False)
snap = o1.set_index(["Season", "checkpoint", "Team"])
final = o1.sort_values("checkpoint").groupby(["Season", "Team"]).position.last()
all_seasons = sorted(o1.Season.unique())
prev_of = dict(zip(all_seasons[1:], all_seasons[:-1]))
for side, col in [("h", "HomeTeam"), ("a", "AwayTeam")]:
    k = list(zip(top.Season, top.checkpoint.astype(int), top[col]))
    for f in ["position", "points", "elo_rank", "elo"]:
        top[f"{f}_{side}"] = snap[f].reindex(k).values
    top[f"prev_{side}"] = [final.get((prev_of[s], t), 21) for s, t in zip(top.Season, top[col])]
top = top.rename(columns={"position_h": "pos_h", "position_a": "pos_a", "points_h": "pts_h", "points_a": "pts_a"})
lines = o1.groupby(["Season", "checkpoint"]).points.apply(lambda p: pd.Series(np.sort(p.values)[::-1], index=range(1, len(p) + 1))).unstack()
top = top.join(lines.add_prefix("p"), on=["Season", "checkpoint"])  # p1 .. p20 = points of 1st .. 20th
second = (o1.sort_values(["Season", "checkpoint", "position"]).groupby(["Season", "checkpoint"]).nth(1)
          .set_index(["Season", "checkpoint"]).Team.rename("second"))
top = top.join(second, on=["Season", "checkpoint"])
top["leader"] = top.join(o1.loc[o1.groupby(["Season", "checkpoint"]).points.idxmax()].set_index(["Season", "checkpoint"]).Team.rename("ldr"),
                         on=["Season", "checkpoint"]).ldr

# --- quality ---
alpha = ((top.gw - 1) / 10).clip(0, 1)
for s in "ha":
    prior = np.where(top[f"prev_{s}"] >= 21, top[f"elo_rank_{s}"], top[f"prev_{s}"])
    top[f"qpos_{s}"] = (1 - alpha) * prior + alpha * (top[f"pos_{s}"] + top[f"elo_rank_{s}"]) / 2
    top[f"cur_{s}"] = np.where(top.gw <= 10, top[f"prev_{s}"], top[f"pos_{s}"])
top["quality"] = -(top.qpos_h + top.qpos_a) / 2
top["cur_avg"] = (top.cur_h + top.cur_a) / 2

# --- stakes, amplified by rivalry ---
for z, w in PRIZE_W.items():
    top[f"Z_{z}"] = w * top[f"ride_all_{z}"]
derby = [DERBIES.get((a, b)) or DERBIES.get((b, a)) for a, b in zip(top.Team_a, top.Team_b)]
top["derby_bonus"] = [d[0] if d else 0.0 for d in derby]
top["derby_name"] = [d[1] if d else "" for d in derby]
x = top.her.where(top.her >= STRONG, 0) + top.derby_bonus
top["amp"] = 1 + AMP * x / (1 + x)
top["stakes"] = K * sum(top[f"Z_{z}"] for z in PRIZE_W) * top.amp

# --- intrigue: evenly matched + surprise package ---
top["gap"] = (top.qpos_h - top.qpos_a).abs()  # places between the sides, on the quality ranking (table + Elo)
top["even"] = -MISMATCH * (top.gap - 6).clip(lower=0)


def surprise(pos, rated):
    return np.where((pos <= 7) & (top.gw >= 6), np.minimum(SURPRISE_CAP, 0.5 * np.maximum(0, rated - pos)), 0.0)


top["surprise"] = np.maximum(surprise(top.pos_h, top.elo_rank_h), surprise(top.pos_a, top.elo_rank_a))
top["base"] = top.quality + top.stakes + top.even + top.surprise


def ordinal(n):
    n = int(n)
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def reason(r):
    """Hook from table facts; the biggest stake decides which story, the rivalry tags along when it amplified it."""
    h, a = (r.HomeTeam, r.pos_h, r.pts_h), (r.AwayTeam, r.pos_a, r.pts_a)
    part = {z: K * r[f"Z_{z}"] * r.amp for z in PRIZE_W}
    z, size = max(part.items(), key=lambda kv: kv[1])
    tag = ""
    if r.amp >= 1.1 and size >= 1.5:
        tag = r.derby_name or ("Old title rivals" if r.her_title >= 0.5 * r.her else "Old rivals")
    if size < 1.5 or r.gw <= 3:  # no table facts worth quoting in the first three rounds
        if r.gw <= 3 and size >= 1.5 and r[f"stake_{z}"] >= 0.3:
            return z, (f"{tag} · " if tag else "") + f"Early {'title' if z == 'title' else 'top-four'} clash: {ordinal(r.prev_h)} v {ordinal(r.prev_a)} last season"
        if r.gw <= 3:
            return "quality", f"Opening weekend: {ordinal(r.prev_h)} v {ordinal(r.prev_a)} last season"
        if r.surprise >= 1:
            c = min([(r.HomeTeam, r.pos_h, r.prev_h), (r.AwayTeam, r.pos_a, r.prev_a)], key=lambda t: t[1] - t[2])
            return "surprise", f"{c[0]} {ordinal(c[1])}, {'promoted' if c[2] >= 21 else ordinal(c[2]) + ' last season'}"
        return "quality", f"Top matchup: {ordinal(h[1])} v {ordinal(a[1])}"
    line = {"title": 1, "cl": 4, "europe": 6, "relegation": 17}[z]
    name = {"title": "Title race", "cl": "Top-four race", "europe": "Race for Europe", "relegation": "Relegation six-pointer"}[z]
    if r[f"stake_{z}"] >= 0.3:  # the two clubs are racing each other
        text = f"{name}: {ordinal(h[1])} v {ordinal(a[1])}, {abs(h[2] - a[2]):.0f} pts apart"
    else:
        club = max([h, a], key=lambda t: t[1]) if z == "relegation" else min([h, a], key=lambda t: abs(t[1] - line - 0.5))
        inside = club[1] <= line
        edge = r[f"p{line + 1}"] if inside else r[f"p{line}"]  # first club outside / last club inside
        gap = abs(club[2] - edge)
        if z == "title":
            text = (f"{club[0]} top, {club[2] - r.p2:.0f} pts clear of {r.second}" if club[0] == r.leader
                    else f"{club[0]} {ordinal(club[1])}, {r.p1 - club[2]:.0f} pts behind {r.leader}")
        elif z == "relegation":
            text = (f"{club[0]} {ordinal(club[1])}, {r.p17 - club[2]:.0f} pts from safety" if club[1] >= 18
                    else f"{club[0]} {ordinal(club[1])}, {club[2] - r.p18:.0f} pts above the drop")
        else:
            where = "top four" if z == "cl" else "the European places"
            text = f"{club[0]} {ordinal(club[1])}, {gap:.0f} pts {'inside' if inside else 'off'} {where}"
    return z, (f"{tag} · " if tag else "") + text


out = []
for season, sg in top.groupby("Season"):
    recent = []
    for gw, g in sg.groupby("gw"):
        start = pd.to_datetime(g.utc).median() - pd.Timedelta(days=3)
        g = g[pd.to_datetime(g.utc) >= start].copy()
        g["rotation"] = [-ROTATION * sum(c in hd for hd in recent for c in (x, y)) for x, y in zip(g.HomeTeam, g.AwayTeam)]
        g["score"] = g.base + g.rotation
        g["best"] = -np.minimum(g.qpos_h, g.qpos_a)
        g["cbest"] = -np.minimum(g.cur_h, g.cur_a)
        new = g.sort_values(["score", "best", "utc", "fd_id"], ascending=[False, False, True, True]).iloc[0]
        cur = g.sort_values(["cur_avg", "cbest", "utc", "fd_id"], ascending=[True, False, True, True]).iloc[0]
        runner = g.drop(new.name).sort_values("score", ascending=False).iloc[0]
        kind, why = reason(new)
        out.append(dict(Season=season, GW=gw, date=new.utc[:10], new=f"{new.HomeTeam} v {new.AwayTeam}",
                        current=f"{cur.HomeTeam} v {cur.AwayTeam}", runner_up=f"{runner.HomeTeam} v {runner.AwayTeam}",
                        changed=new.fd_id != cur.fd_id, kind=kind, reason=why, quality=new.quality, stakes=new.stakes,
                        intrigue=new.even + new.surprise, rotation=new.rotation, score=new.score, margin=new.score - runner.score))
        recent = (recent + [{new.HomeTeam, new.AwayTeam}])[-2:]

res = pd.DataFrame(out)
res.to_csv(D / "headline_picks.csv", index=False)
SHORT = {"Manchester ": "Man ", "Tottenham Hotspur": "Spurs", "Wolverhampton Wanderers": "Wolves", "Nottingham Forest": "Forest",
         "Brighton & Hove Albion": "Brighton", "West Ham United": "West Ham", "Newcastle United": "Newcastle", "AFC Bournemouth": "Bournemouth",
         "Crystal Palace": "Palace", "Leicester City": "Leicester", "Ipswich Town": "Ipswich", "Leeds United": "Leeds", "Aston Villa": "Villa"}


def short(s):
    for a, b in SHORT.items():
        s = s.replace(a, b)
    return s


for season, g in res.groupby("Season"):
    print(f"\n=== {season}: {g.changed.sum()} of {len(g)} change; kinds {g.kind.value_counts().to_dict()}")
    print("GW  new headline            current rule             runner-up                 Q    stk  int  rot  margin  reason")
    for r in g.itertuples():
        print(f"{r.GW:2d}  {short(r.new):22s}{'*' if r.changed else ' '}{short(r.current):24s} {short(r.runner_up):24s}"
              f"{r.quality:5.1f}{r.stakes:5.1f}{r.intrigue:5.1f}{r.rotation:5.0f}{r.margin:7.1f}   {short(r.reason)}")
    clubs = pd.Series([c for p in g.new for c in p.split(" v ")]).value_counts()
    print(f"clubs headlining: {len(clubs)}; most: " + ", ".join(f"{short(c)} {n}" for c, n in clubs.head(4).items()))
