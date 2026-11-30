"""Fetch a Premier League season's fixtures (with real matchday numbers) from football-data.org into data/.

Usage: python fetch_fixtures.py 2024 2025   (season start years)
The API key comes from FOOTBALL_DATA_API_KEY, else the repo's .env.local.
"""
import json
import os
import sys
import urllib.request
from pathlib import Path

DATA = Path(__file__).parent / "data"


def api_key():
    if key := os.environ.get("FOOTBALL_DATA_API_KEY"):
        return key
    env = Path(__file__).resolve().parents[2] / ".env.local"
    for line in env.read_text().splitlines():
        if line.startswith("FOOTBALL_DATA_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"')
    sys.exit("FOOTBALL_DATA_API_KEY not set and not found in .env.local")


DATA.mkdir(exist_ok=True)
for year in sys.argv[1:] or ["2024", "2025"]:
    req = urllib.request.Request(f"https://api.football-data.org/v4/competitions/PL/matches?season={year}",
                                 headers={"X-Auth-Token": api_key()})
    body = json.load(urllib.request.urlopen(req))
    assert len(body.get("matches", [])) == 380, body.get("message", body)
    (DATA / f"fd_{year}.json").write_text(json.dumps(body))
    print(f"{year}: {len(body['matches'])} fixtures -> data/fd_{year}.json")
