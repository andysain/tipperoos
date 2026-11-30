"""Headline match v5: what keeps a tipping competition interesting — what rides on the result × could it go either way.

Score in league places (higher = better headline):
  interest   K × Σ_prize value × stake × rivalry amplifier × closeness
             stake    = ½·expected swing + ¼·win-v-loss range, both league-wide (every club's chance of the prize),
                        each with its simulation-noise floor subtracted; prizes: title 1, relegation 0.8, top four 0.5
             closeness = 1 − (gap between the sides on the quality ranking)/12, floored at 0.25
             rivalry  = 1 + 0.5·x/(1+x), x = Strong+ heritage + derby bonus — only ever multiplies stakes
  quality    −average position, capped at 12 so a relegation decider isn't buried
             (GW1 = last season's finish, Elo rank for promoted clubs → by GW11 ½ live position + ½ Elo rank)
  intrigue   −3 × (1 − closeness)/0.75 for a mismatch; + up to 2 for form (a strong side in a slump, a hot streak)
             and for a surprise package (top-7 club above its Elo rank)
  rotation   −1.5 per club per appearance in the previous two headlines, and −1 per headline a club has had this
             season beyond twice its fair share (2 × rounds so far / 20), so the same clubs don't front every week
Everything is read from one snapshot per round, taken when selection would run (model.py's round checkpoints).
"""
import json
import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd

D = Path(__file__).parent / "data"  # gitignored: model CSVs + football-data.org fixture JSON
MEMORY, GRIEVANCE_WEIGHT, STRONG = 0.5, 0.5, 0.4
K, AMP, QCAP, SURPRISE_CAP, FORM_CAP = 50, 0.5, 12, 2.0, 2.0
knob = lambda name, default: float(os.environ.get(name, default))  # research knobs, overridable from the shell
ROTATION = knob("ROTATION", 1.5)  # per club per appearance in the previous two headlines
FATIGUE = knob("FATIGUE", 1)  # per headline a club has had this season beyond SHARE × its fair share
SHARE = knob("SHARE", 2)  # fair share = 2 clubs × (rounds so far) / 20 clubs
CLOSE_DIV = knob("CLOSE_DIV", 12)  # closeness = 1 − quality gap / CLOSE_DIV
VALUE = {"title": 1.0, "relegation": 0.8, "cl": 0.5}
HERITAGE_PRIZES = ["title", "cl", "promotion", "playoff", "relegation"]
SEASON_YEAR = {"2024/2025": 2024, "2025/2026": 2025, "2026/2027": 2026}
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
COLS = ["stake", "harm_home", "harm_away", "ride_zone", "ride_all", "ride_floor", "range_all", "range_floor"]
for z in ZONES:
    for c in COLS:
        m[f"{c}_{z}"] = m.get(f"{c}_{z}", 0.0)
    ss[z] = ss.get(z, 0.0)
m = m.fillna({f"{c}_{z}": 0 for c in COLS for z in ZONES})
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


her = heritage(HERITAGE_PRIZES, "her").reset_index()

# --- fixtures with real matchdays; candidates = the round's main window (rearranged games already played drop out) ---
rows = []
for season, year in SEASON_YEAR.items():
    for x in json.load(open(D / f"fd_{year}.json"))["matches"]:
        nm = lambda t: t["name"].removesuffix(" FC").removesuffix(" AFC") if t["name"] != "AFC Bournemouth" else t["name"]  # provider → results-data names
        rows.append((season, nm(x["homeTeam"]), nm(x["awayTeam"]), x["matchday"], pd.Timestamp(x["utcDate"]).tz_convert(None), x["id"]))
fd = pd.DataFrame(rows, columns=["Season", "HomeTeam", "AwayTeam", "gw", "utc", "fd_id"])
med = fd.groupby(["Season", "gw"]).utc.median()
fd["window_start"] = [med.get((s, g - 1), pd.Timestamp.min) + pd.Timedelta(days=1) for s, g in zip(fd.Season, fd.gw)]
fd["candidate"] = fd.utc > fd.window_start
fd["sel"] = fd[fd.candidate].groupby(["Season", "gw"]).utc.transform("min")
fd["sel"] = fd.groupby(["Season", "gw"]).sel.transform("min")  # selection time = first kickoff of the main window
seasons = sys.argv[1:] or list(SEASON_YEAR)
top = fd[fd.Season.isin(seasons)].merge(m[m.Tier == 1], on=["Season", "HomeTeam", "AwayTeam"], how="left", validate="1:1")
# season in progress: unplayed fixtures are scored from model.py's snapshot after the latest results (data/upcoming.csv).
# That snapshot is only a true selection-time view for the NEXT round, so later rounds are dropped.
top["upcoming"] = top.checkpoint.isna()
if (D / "upcoming.csv").exists() and top.upcoming.any():
    up = pd.read_csv(D / "upcoming.csv").set_index(["Season", "HomeTeam", "AwayTeam"])
    idx = pd.MultiIndex.from_frame(top.loc[top.upcoming, ["Season", "HomeTeam", "AwayTeam"]])
    for c in up.columns.intersection(top.columns):
        top.loc[top.upcoming, c] = up[c].reindex(idx).values
    top.loc[top.upcoming, "Team_a"] = top.loc[top.upcoming, ["HomeTeam", "AwayTeam"]].min(axis=1)
    top.loc[top.upcoming, "Team_b"] = top.loc[top.upcoming, ["HomeTeam", "AwayTeam"]].max(axis=1)
rounds = top[top.candidate].groupby(["Season", "gw"]).agg(missing=("checkpoint", lambda c: c.isna().any()), upcoming=("upcoming", "any"))
first_upcoming = rounds[rounds.upcoming].reset_index().groupby("Season").gw.min()
keep = rounds[~rounds.missing & (~rounds.upcoming | rounds.index.map(lambda k: first_upcoming.get(k[0]) == k[1]))].index
top = top[pd.MultiIndex.from_frame(top[["Season", "gw"]]).isin(keep)].copy()
assert top.checkpoint.notna().all()
ckp = top.checkpoint.astype(int)
top["checkpoint"] = ckp
top = top.merge(her, on=KEY, how="left").fillna({"her": 0})
top["snap"] = top[top.candidate].groupby(["Season", "gw"]).checkpoint.transform("min")  # the round's selection-time snapshot

# --- table facts at the selection-time snapshot ---
o1 = odds[odds.Tier == 1].copy()
o1["elo_rank"] = o1.groupby(["Season", "checkpoint"]).elo.rank(ascending=False)
snap = o1.set_index(["Season", "checkpoint", "Team"])
final = o1.sort_values("checkpoint").groupby(["Season", "Team"]).position.last()
all_seasons = sorted(o1.Season.unique())
prev_of = dict(zip(all_seasons[1:], all_seasons[:-1]))
top = top[top.candidate].copy()
top["snap"] = top.snap.astype(int)
for side, col in [("h", "HomeTeam"), ("a", "AwayTeam")]:
    k = list(zip(top.Season, top.snap, top[col]))
    for f, out in [("position", "pos"), ("points", "pts"), ("elo_rank", "elo_rank"), ("elo", "elo")]:
        top[f"{out}_{side}"] = snap[f].reindex(k).values
    top[f"prev_{side}"] = [final.get((prev_of[s], t), 21) for s, t in zip(top.Season, top[col])]
    # games left (this one included) and recent form, as of selection time
    top[f"left_{side}"] = [((fd.Season == s) & ((fd.HomeTeam == t) | (fd.AwayTeam == t)) & (fd.utc >= sel)).sum()
                           for s, t, sel in zip(top.Season, top[col], top.sel)]
lines = o1.groupby(["Season", "checkpoint"]).points.apply(lambda p: pd.Series(np.sort(p.values)[::-1], index=range(1, len(p) + 1))).unstack()
top = top.join(lines.add_prefix("p"), on=["Season", "snap"])  # p1..p20 = points of 1st..20th
first_two = o1.sort_values(["Season", "checkpoint", "position"]).groupby(["Season", "checkpoint"]).Team.agg(lambda s: list(s)[:2])
top["leader"] = [first_two[s, c][0] for s, c in zip(top.Season, top.snap)]
top["second"] = [first_two[s, c][1] for s, c in zip(top.Season, top.snap)]

played = m[m.Tier == 1].assign(Date=lambda d: pd.to_datetime(d.Date)).sort_values("Date")


def form(season, team, before):
    """Results (W/D/L), most recent first, in league games before selection time."""
    g = played[(played.Season == season) & ((played.HomeTeam == team) | (played.AwayTeam == team)) & (played.Date < before.normalize())]
    res = ["W" if (h == team) == (hg > ag) and hg != ag else "D" if hg == ag else "L"
           for h, hg, ag in zip(g.HomeTeam, g.hGoal, g.aGoal)]
    return res[::-1]


def run(res, kind):
    n = 0
    for r in res:
        if (kind == "W" and r == "W") or (kind == "L" and r == "L") or (kind == "U" and r != "L"):
            n += 1
        else:
            break
    return n


for side, col in [("h", "HomeTeam"), ("a", "AwayTeam")]:
    f = [form(s, t, sel) for s, t, sel in zip(top.Season, top[col], top.sel)]
    top[f"wins_{side}"] = [run(x, "W") for x in f]
    top[f"losses_{side}"] = [run(x, "L") for x in f]
    top[f"pts5_{side}"] = [sum({"W": 3, "D": 1, "L": 0}[r] for r in x[:5]) for x in f]

# --- quality and closeness ---
alpha = ((top.gw - 1) / 10).clip(0, 1)
for s in "ha":
    prior = np.where(top[f"prev_{s}"] >= 21, top[f"elo_rank_{s}"], top[f"prev_{s}"])
    top[f"qpos_{s}"] = (1 - alpha) * prior + alpha * (top[f"pos_{s}"] + top[f"elo_rank_{s}"]) / 2
    top[f"cur_{s}"] = np.where(top.gw <= 10, top[f"prev_{s}"], top[f"pos_{s}"])  # the app's current rule
top["quality"] = -np.minimum((top.qpos_h + top.qpos_a) / 2, QCAP)
top["cur_avg"] = (top.cur_h + top.cur_a) / 2
top["close"] = (1 - (top.qpos_h - top.qpos_a).abs() / CLOSE_DIV).clip(0.25, 1)

# --- stakes: league-wide, noise-floor corrected, × rivalry × closeness ---
derby = [DERBIES.get((a, b)) or DERBIES.get((b, a)) for a, b in zip(top.Team_a, top.Team_b)]
top["derby_name"] = [d[1] if d else "" for d in derby]
x = knob("HERITAGE", 0) * top.her.where(top.her >= STRONG, 0) + [d[0] if d else 0.0 for d in derby]  # ADR 0014 D4: derby list only; HERITAGE=1 restores model heritage (changed 0 of 88 picks)
top["amp"] = 1 + AMP * x / (1 + x)
for z, v in VALUE.items():
    exp_swing = (top[f"ride_all_{z}"] - top[f"ride_floor_{z}"]).clip(lower=0)
    rng = (top[f"range_all_{z}"] - top[f"range_floor_{z}"]).clip(lower=0)
    top[f"I_{z}"] = K * v * (0.5 * exp_swing + 0.25 * rng) * top.amp * top.close
top["interest"] = sum(top[f"I_{z}"] for z in VALUE)

# --- intrigue: mismatch, form, surprise ---
top["mismatch"] = -3 * (1 - top.close) / 0.75


def form_bonus(r, s):
    strong, top_half = r[f"elo_rank_{s}"] <= 6, r[f"pos_{s}"] <= 10
    if strong and (r[f"losses_{s}"] >= 3 or r[f"pts5_{s}"] <= 3):
        return 1.5, "slump"
    if top_half and (r[f"wins_{s}"] >= 4 or r[f"pts5_{s}"] >= 13):
        return 1.0, "hot"
    return 0.0, ""


fb = [max(form_bonus(r, "h"), form_bonus(r, "a")) for _, r in top.iterrows()]
top["form"] = np.minimum([b for b, _ in fb], FORM_CAP)


def surprise(pos, rated):
    return np.where((pos <= 7) & (top.gw >= 6), np.minimum(SURPRISE_CAP, 0.5 * np.maximum(0, rated - pos)), 0.0)


top["surprise"] = np.maximum(surprise(top.pos_h, top.elo_rank_h), surprise(top.pos_a, top.elo_rank_a))
top["base"] = top.quality + top.interest + top.mismatch + top.form + top.surprise


# --- reason line: table facts only ---
def ordinal(n):
    n = int(n)
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def pts(n):
    n = int(round(n))
    return "level on points" if n == 0 else f"{n} pt{'s' if n != 1 else ''}"


def apart(a, b):
    d = abs(a - b)
    return "level on points" if d == 0 else f"{pts(d)} apart"


def form_tag(r):
    for s, team in [("h", r.HomeTeam), ("a", r.AwayTeam)]:
        if r[f"elo_rank_{s}"] <= 6 and r[f"losses_{s}"] >= 3:
            return f"{team} have lost {r[f'losses_{s}']} in a row"
    for s, team in [("h", r.HomeTeam), ("a", r.AwayTeam)]:
        if r[f"pos_{s}"] <= 10 and r[f"wins_{s}"] >= 4:
            return f"{team} have won {r[f'wins_{s}']} in a row"
    return ""


def left(n):
    return f", {n} games left" if n <= 10 else ""  # only worth quoting in the run-in


def story(r):
    h, a = (r.HomeTeam, r.pos_h, r.pts_h, r.left_h), (r.AwayTeam, r.pos_a, r.pts_a, r.left_a)
    part = {z: r[f"I_{z}"] for z in VALUE}
    z, size = max(part.items(), key=lambda kv: kv[1])
    if r.gw == 1:
        return "opener", f"Opening weekend: last season's {ordinal(r.prev_h)} v {ordinal(r.prev_a)}"
    if size < 1.5:
        if r.surprise >= 1:
            c = min([(r.HomeTeam, r.pos_h, r.prev_h), (r.AwayTeam, r.pos_a, r.prev_a)], key=lambda t: t[1] - t[2])
            return "surprise", f"{c[0]} {ordinal(c[1])}, {'promoted' if c[2] >= 21 else ordinal(c[2]) + ' last season'}"
        return "quality", f"{ordinal(h[1])} v {ordinal(a[1])}, {apart(h[2], a[2])}"
    both = r[f"stake_{z}"] >= 0.3  # the two clubs are racing each other for this prize
    if z == "title":
        L, C = r.p1, r.p2
        chaser_left = r.left_h if r.HomeTeam == r.second else r.left_a if r.AwayTeam == r.second else None
        if both or (h[1] <= 3 and a[1] <= 3):
            return z, f"Title six-pointer: {ordinal(h[1])} v {ordinal(a[1])}, {apart(h[2], a[2])}"
        if r.gw <= 8:  # too early for title-race talk about one club
            return z, f"{ordinal(h[1])} v {ordinal(a[1])}, {apart(h[2], a[2])}"
        if chaser_left is not None and L > C + 1 + 3 * (chaser_left - 1):
            return z, f"{r.second} must win or {r.leader} are champions"
        leader_side = h if r.HomeTeam == r.leader else a if r.AwayTeam == r.leader else None
        if leader_side:
            g2 = (fd[(fd.Season == r.Season) & ((fd.HomeTeam == r.second) | (fd.AwayTeam == r.second)) & (fd.utc >= r.sel)]).shape[0]
            if L + 3 > C + 3 * g2:
                return z, f"{r.leader} can clinch the title with a win"
            return z, f"Leaders {r.leader} {pts(L - C)} clear{left(leader_side[3])}"
        club = min([h, a], key=lambda t: t[1])
        return z, f"{club[0]} {ordinal(club[1])}, {pts(L - club[2])} behind {r.leader}{left(club[3])}"
    if z == "cl":
        if both:
            return z, f"Top-four six-pointer: {ordinal(h[1])} v {ordinal(a[1])}, {apart(h[2], a[2])}"
        if r.gw <= 8:  # too early to talk about one club's top-four chances
            return z, f"{ordinal(h[1])} v {ordinal(a[1])}, {apart(h[2], a[2])}"
        club = min([h, a], key=lambda t: abs(t[1] - 4.5))
        if club[1] <= 4:
            gap = club[2] - r.p5
            return z, f"{club[0]} {ordinal(club[1])}, " + ("level with 5th" if gap == 0 else f"{pts(gap)} above 5th")
        gap = r.p4 - club[2]
        return z, f"{club[0]} {ordinal(club[1])}, " + ("level with 4th" if gap == 0 else f"{pts(gap)} off the top four")
    if both:
        return z, f"Relegation six-pointer: {ordinal(h[1])} v {ordinal(a[1])}, {apart(h[2], a[2])}"
    club = min([h, a], key=lambda t: abs(t[1] - 17.5))  # the club nearest the drop line carries the story
    if club[1] >= 18:
        return z, f"{club[0]} {pts(r.p17 - club[2])} from safety{left(club[3])}"
    return z, f"{club[0]} {ordinal(club[1])}, {pts(club[2] - r.p18)} above the drop{left(club[3])}"


def reason(r, earlier):
    kind, text = story(r)
    tags = [t for t in [r.derby_name if r.amp >= 1.1 and kind in VALUE else "", form_tag(r)] if t]
    rev = earlier[(earlier.HomeTeam == r.AwayTeam) & (earlier.AwayTeam == r.HomeTeam)]
    if len(rev) and abs(rev.hGoal.iloc[0] - rev.aGoal.iloc[0]) >= 3:
        x = rev.iloc[0]
        tags.append(f"reverse fixture {x.HomeTeam} {x.hGoal}-{x.aGoal} {x.AwayTeam}")
    prefix = "Final day · " if r.gw == 38 else ""
    return kind, prefix + text + "".join(f" · {t}" for t in tags)


out, rank_rows = [], []
for season, sg in top.groupby("Season"):
    recent, count = [], {}
    for gw, g in sg.groupby("gw"):
        g = g.copy()
        allowance = SHARE * 2 * (gw - 1) / 20
        g["rotation"] = [-ROTATION * sum(c in hd for hd in recent for c in (x, y))
                         - FATIGUE * sum(max(0, count.get(c, 0) - allowance) for c in (x, y)) for x, y in zip(g.HomeTeam, g.AwayTeam)]
        g["score"] = g.base + g.rotation
        g["best"] = -np.minimum(g.qpos_h, g.qpos_a)
        g["cbest"] = -np.minimum(g.cur_h, g.cur_a)
        new = g.sort_values(["score", "best", "utc", "fd_id"], ascending=[False, False, True, True]).iloc[0]
        cur = g.sort_values(["cur_avg", "cbest", "utc", "fd_id"], ascending=[True, False, True, True]).iloc[0]
        runner = g.drop(new.name).sort_values("score", ascending=False).iloc[0]
        ranked_g = g.sort_values(["score", "best", "utc", "fd_id"], ascending=[False, False, True, True]).reset_index(drop=True)
        for i, r in ranked_g.iterrows():
            rank_rows.append(dict(Season=season, GW=gw, rank=i + 1, fixture=f"{r.HomeTeam} v {r.AwayTeam}", kickoff=str(r.utc)[:16],
                                  score=r.score, quality=r.quality, interest=r.interest, close=r.close, form=r.form,
                                  surprise=r.surprise, mismatch=r.mismatch, rotation=r.rotation,
                                  reason=reason(r, played[(played.Season == season) & (played.Date < r.sel.normalize())])[1] if i < 3 else "",
                                  current_rule=r.fd_id == cur.fd_id, upcoming=bool(r.upcoming)))
        kind, why = reason(new, played[(played.Season == season) & (played.Date < new.sel.normalize())])
        out.append(dict(Season=season, GW=gw, date=str(new.utc)[:10], new=f"{new.HomeTeam} v {new.AwayTeam}",
                        current=f"{cur.HomeTeam} v {cur.AwayTeam}", runner_up=f"{runner.HomeTeam} v {runner.AwayTeam}",
                        changed=new.fd_id != cur.fd_id, kind=kind, reason=why, quality=new.quality, interest=new.interest,
                        close=new.close, intrigue=new.mismatch + new.form + new.surprise, rotation=new.rotation,
                        score=new.score, margin=new.score - runner.score))
        recent = (recent + [{new.HomeTeam, new.AwayTeam}])[-2:]
        for c in (new.HomeTeam, new.AwayTeam):
            count[c] = count.get(c, 0) + 1

res = pd.DataFrame(out)
res.to_csv(D / "headline_picks.csv", index=False)
pd.DataFrame(rank_rows).to_csv(D / "headline_rankings.csv", index=False)
SHORT = {"Manchester ": "Man ", "Tottenham Hotspur": "Spurs", "Wolverhampton Wanderers": "Wolves", "Nottingham Forest": "Forest",
         "Brighton & Hove Albion": "Brighton", "West Ham United": "West Ham", "Newcastle United": "Newcastle", "AFC Bournemouth": "Bournemouth",
         "Crystal Palace": "Palace", "Leicester City": "Leicester", "Ipswich Town": "Ipswich", "Leeds United": "Leeds", "Aston Villa": "Villa"}


def short(s):
    for a, b in SHORT.items():
        s = s.replace(a, b)
    return s


if __name__ == "__main__":
    for season, g in res.groupby("Season"):
        print(f"\n=== {season}: {g.changed.sum()} of {len(g)} change; kinds {g.kind.value_counts().to_dict()}")
        print("GW  new headline            current rule             runner-up                 Q   int  cls  itg  rot  margin  reason")
        for r in g.itertuples():
            print(f"{r.GW:2d}  {short(r.new):22s}{'*' if r.changed else ' '}{short(r.current):24s} {short(r.runner_up):24s}"
                  f"{r.quality:5.1f}{r.interest:5.1f}{r.close:5.2f}{r.intrigue:5.1f}{r.rotation:5.1f}{r.margin:7.1f}   {short(r.reason)}")
        clubs = pd.Series([c for p in g.new for c in p.split(" v ")]).value_counts()
        print(f"clubs headlining: {len(clubs)}; top-five share {clubs.head(5).sum() / clubs.sum():.0%}; most: "
              + ", ".join(f"{short(c)} {n}" for c, n in clubs.head(4).items()) + f"; weeks won by < 1 place: {(g.margin < 1).sum()}")
