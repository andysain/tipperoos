// Season simulation for the Headline v5 method -- docs/adr/0014-headline-by-stakes-and-closeness.md
// D3, issue #235. Pure: no I/O, seeded randomness. A port of
// research/headline-match/model.py:69-99 (simulate, contest) and 255-270
// (swing, range and their noise floors). Numbers can't match numpy's stream,
// so parity with the research is on top picks, not values (#235 log D3).

import { HOME_ADVANTAGE } from "./elo";

export const SIMULATIONS = 10_000;
export const RATING_NOISE = 40; // per-simulation strength noise (SD)
export const WIN_POINTS = 3;

export type Prize = "title" | "topFour" | "relegation";
export const PRIZES: readonly Prize[] = ["title", "topFour", "relegation"];

export interface SimClub {
  teamId: string;
  points: number;
  goalDifference: number;
  rating: number; // current Elo
}

export interface SimFixture {
  id: string;
  homeId: string;
  awayId: string;
}

// Per fixture and prize, summed over every club (ADR 0014 D3).
export interface PrizeStakes {
  swing: number; // expected |change in prize chance|, averaged over results
  swingFloor: number; // what sampling noise alone would give
  range: number; // |chance if home wins - chance if away wins|
  rangeFloor: number;
  contest: number; // -4 x covariance of the two clubs' prize indicators
}

export interface SimulationResult {
  chances: Record<string, Record<Prize, number>>;
  fixtures: Record<string, Record<Prize, PrizeStakes>>;
}

// D4: anything not completed is still to be played, postponed included.
export function remainingFixtures<
  T extends SimFixture & { status: "scheduled" | "completed" | "postponed" },
>(matches: readonly T[]): T[] {
  return matches.filter((m) => m.status !== "completed");
}

// FNV-1a over "season:gameweek" -> a 32-bit seed (ADR 0014 D3).
export function seedFor(seasonId: string, gameweekNumber: number): number {
  let h = 0x811c9dc5;
  for (const ch of `${seasonId}:${gameweekNumber}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rand: () => number): number {
  // Box-Muller; 1 - rand() keeps the log argument in (0, 1].
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
}

// Home win and draw probabilities from an Elo gap; draws peak at 30% for
// evenly matched sides (model.py:69-74).
export function outcomeProbs(
  home: number,
  away: number,
): { home: number; draw: number } {
  const e = 1 / (1 + 10 ** (-(home - away + HOME_ADVANTAGE) / 400));
  const draw = 0.3 * (1 - (2 * e - 1) ** 2);
  return { home: e - draw / 2, draw };
}

// Finishing positions each prize covers, as [first, last] 0-based ranks.
function prizeRanks(n: number): Record<Prize, [number, number]> {
  return { title: [0, 0], topFour: [0, 3], relegation: [n - 3, n - 1] };
}

export function simulateSeason(params: {
  clubs: readonly SimClub[];
  remaining: readonly SimFixture[];
  seed: number;
  simulations?: number;
}): SimulationResult {
  const { clubs, remaining, seed } = params;
  const N = params.simulations ?? SIMULATIONS;
  const n = clubs.length;
  const F = remaining.length;
  const idx = new Map(clubs.map((c, i) => [c.teamId, i]));
  const at = (id: string) => {
    const i = idx.get(id);
    if (i === undefined)
      throw new Error(`simulateSeason: team ${id} is not in the table`);
    return i;
  };
  const home = remaining.map((f) => at(f.homeId));
  const away = remaining.map((f) => at(f.awayId));
  const ranges = prizeRanks(n);
  const rand = mulberry32(seed);

  // Per simulation: each fixture's outcome (0 home, 1 draw, 2 away) and each
  // club's 0-based final rank.
  const outcome = new Uint8Array(N * F);
  const rank = new Uint8Array(N * n);
  const strength = new Float64Array(n);
  const total = new Float64Array(n);
  const order = Array.from({ length: n }, (_, i) => i);

  for (let s = 0; s < N; s++) {
    for (let i = 0; i < n; i++) {
      strength[i] = clubs[i].rating + RATING_NOISE * normal(rand);
      // Ties break on current goal difference, then at random (model.py:83).
      total[i] =
        clubs[i].points + clubs[i].goalDifference * 1e-3 + rand() * 1e-6;
    }
    for (let j = 0; j < F; j++) {
      const p = outcomeProbs(strength[home[j]], strength[away[j]]);
      const u = rand();
      const o = u < p.home ? 0 : u < p.home + p.draw ? 1 : 2;
      outcome[s * F + j] = o;
      if (o === 0) total[home[j]] += WIN_POINTS;
      else if (o === 2) total[away[j]] += WIN_POINTS;
      else {
        total[home[j]] += 1;
        total[away[j]] += 1;
      }
    }
    order.sort((a, b) => total[b] - total[a]);
    for (let r = 0; r < n; r++) rank[s * n + order[r]] = r;
  }

  const inPrize = (s: number, i: number, z: Prize) => {
    const r = rank[s * n + i];
    return r >= ranges[z][0] && r <= ranges[z][1];
  };

  const chances: SimulationResult["chances"] = {};
  const pz = {} as Record<Prize, Float64Array>;
  for (const z of PRIZES) {
    pz[z] = new Float64Array(n);
    for (let s = 0; s < N; s++)
      for (let i = 0; i < n; i++) if (inPrize(s, i, z)) pz[z][i]++;
    for (let i = 0; i < n; i++) pz[z][i] /= N;
  }
  clubs.forEach((c, i) => {
    chances[c.teamId] = {
      title: pz.title[i],
      topFour: pz.topFour[i],
      relegation: pz.relegation[i],
    };
  });

  const c0 = Math.sqrt(2 / Math.PI);
  const fixtures: SimulationResult["fixtures"] = {};
  const hits = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let j = 0; j < F; j++) {
    const count = [0, 0, 0];
    for (let s = 0; s < N; s++) count[outcome[s * F + j]]++;
    const nO = count.map((c) => Math.max(c, 1)); // model.py: max(count, 1)
    const stakes = {} as Record<Prize, PrizeStakes>;
    for (const z of PRIZES) {
      for (const h of hits) h.fill(0);
      let both = 0;
      for (let s = 0; s < N; s++) {
        const o = outcome[s * F + j];
        const [lo, hi] = ranges[z];
        for (let i = 0; i < n; i++) {
          const r = rank[s * n + i];
          if (r >= lo && r <= hi) hits[o][i]++;
        }
        if (inPrize(s, home[j], z) && inPrize(s, away[j], z)) both++;
      }
      let swing = 0;
      let swingFloor = 0;
      let range = 0;
      let rangeFloor = 0;
      for (let i = 0; i < n; i++) {
        const p = pz[z][i];
        const pq = p * (1 - p);
        // Change in this club's chance given each result (0 when that result never happened).
        const d = [0, 1, 2].map((o) =>
          count[o] ? hits[o][i] / count[o] - p : 0,
        );
        for (let o = 0; o < 3; o++) {
          swing += (count[o] / N) * Math.abs(d[o]);
          swingFloor +=
            (nO[o] / N) * c0 * Math.sqrt(pq * Math.max(1 / nO[o] - 1 / N, 0));
        }
        range += Math.abs(d[0] - d[2]);
        rangeFloor += c0 * Math.sqrt(pq * (1 / nO[0] + 1 / nO[2]));
      }
      const contest = -4 * (both / N - pz[z][home[j]] * pz[z][away[j]]);
      stakes[z] = {
        swing,
        swingFloor,
        range,
        rangeFloor,
        contest: contest === 0 ? 0 : contest,
      };
    }
    fixtures[remaining[j].id] = stakes;
  }

  return { chances, fixtures };
}
