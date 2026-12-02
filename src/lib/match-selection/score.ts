// Headline v5 score, in league places -- docs/adr/0014-headline-by-stakes-and-closeness.md
// D2, issue #235. Pure: no I/O. A port of research/headline-match/headline.py
// (154-202 terms, 295-306 rotation and ranking); where D2's prose and the
// Python differ, the Python wins (#235 decision log D1).

import type { EloResult } from "./elo";
import { PRIZES, type Prize, type PrizeStakes } from "./simulate";

export const METHOD_VERSION = "headline-v5";

// Every tunable value. Changing any of them is a new METHOD_VERSION (D2).
export const CONSTANTS = {
  K: 50,
  prizeValue: { title: 1, relegation: 0.8, topFour: 0.5 },
  rivalry: 0.5, // multiplier on d/(1+d), d = derby bonus
  qualityCap: 12,
  closenessDivisor: 12,
  closenessFloor: 0.25,
  blendGameweeks: 10, // quality ranking blends from last season to live by GW11
  mismatch: 3,
  slump: 1.5, // top-6-rated club: 3+ defeats, or <= 3 pts from its last 5 once it has played 5
  hot: 1, // top-half club: 4+ wins or >= 13 pts from the last 5
  formCap: 2,
  surprisePerPlace: 0.5,
  surpriseCap: 2,
  surpriseFromGameweek: 6,
  rotation: 1.5, // per club per appearance in the previous two Headlines
  fatigue: 1, // per Headline beyond `share` x the fair share
  share: 2,
  // Two clubs "racing each other" (reason line): research stake >= 0.3, where
  // stake = contest x zone weight / reference (model.py:358). As raw contest
  // that is 0.3 x reference / weight: title 0.379/1.0, top four 0.322/0.6,
  // relegation 0.371/0.75 (run_v5.log:161, #235 log D4).
  contestCutoff: { title: 0.114, topFour: 0.161, relegation: 0.148 },
} as const;

// Derby bonus by football-data team id (ADR 0014 D2; classic 0.5, regional
// 0.25, minor 0.1). A pair not both in the league this season is inert.
export const DERBIES: readonly (readonly [string, string, number])[] = [
  ["57", "73", 0.5], // Arsenal v Tottenham, North London
  ["62", "64", 0.5], // Everton v Liverpool, Merseyside
  ["65", "66", 0.5], // Man City v Man United, Manchester
  ["64", "66", 0.5], // Liverpool v Man United, North-West
  ["67", "71", 0.5], // Newcastle v Sunderland, Tyne-Wear
  ["61", "73", 0.25], // Chelsea v Tottenham, London
  ["57", "61", 0.25], // Arsenal v Chelsea, London
  ["61", "563", 0.25], // Chelsea v West Ham, London
  ["73", "563", 0.1], // Tottenham v West Ham, London
  ["402", "63", 0.25], // Brentford v Fulham, West London
  ["397", "354", 0.25], // Brighton v Crystal Palace, M23
  ["58", "76", 0.25], // Aston Villa v Wolves, West Midlands
  ["341", "66", 0.25], // Leeds v Man United, Roses
  ["338", "351", 0.25], // Leicester v Nottingham Forest, East Midlands
  ["349", "68", 0.25], // Ipswich v Norwich, East Anglian
];

export interface Form {
  winRun: number;
  lossRun: number;
  points5: number;
  games5: number; // games behind points5 (fewer than 5 early in the season)
}

export interface ScoreClub {
  teamId: string;
  providerTeamId: string;
  position: number; // live league position
  previousPosition: number | null; // null = promoted
  rating: number; // current Elo
  form: Form;
}

export interface ScoreCandidate {
  fixtureId: string;
  providerMatchId: string;
  homeId: string;
  awayId: string;
  kickoffTime: Date;
}

export interface HeadlinePair {
  homeId: string;
  awayId: string;
}

export type FormResult = Omit<EloResult, "providerMatchId">;

export interface RankedCandidate {
  fixtureId: string;
  providerMatchId: string;
  kickoffTime: Date;
  score: number;
  quality: number;
  closeness: number;
  interest: Record<Prize, number>;
  mismatch: number;
  form: number;
  surprise: number;
  rotation: number;
  bestQualityPosition: number; // the better club's quality position (tiebreak)
}

// Rank 1 = highest rating; ties share the average rank (pandas rank()).
export function eloRanks(
  ratings: Readonly<Record<string, number>>,
): Record<string, number> {
  const values = Object.values(ratings);
  const out: Record<string, number> = {};
  for (const [id, r] of Object.entries(ratings)) {
    const above = values.filter((v) => v > r).length;
    const same = values.filter((v) => v === r).length;
    out[id] = above + (same + 1) / 2;
  }
  return out;
}

// GW1 = last season's finish (Elo rank for a promoted club), blending
// linearly to (live position + Elo rank)/2 by GW11.
export function qualityPosition(
  gameweek: number,
  previousPosition: number | null,
  position: number,
  eloRank: number,
): number {
  const alpha = Math.min(
    Math.max((gameweek - 1) / CONSTANTS.blendGameweeks, 0),
    1,
  );
  const prior = previousPosition ?? eloRank;
  return (1 - alpha) * prior + (alpha * (position + eloRank)) / 2;
}

export function closeness(qHome: number, qAway: number): number {
  return Math.max(
    1 - Math.abs(qHome - qAway) / CONSTANTS.closenessDivisor,
    CONSTANTS.closenessFloor,
  );
}

export function quality(qHome: number, qAway: number): number {
  return -Math.min((qHome + qAway) / 2, CONSTANTS.qualityCap);
}

export function mismatch(close: number): number {
  return (-CONSTANTS.mismatch * (1 - close)) / 0.75 || 0;
}

export function derbyBonus(providerA: string, providerB: string): number {
  const hit = DERBIES.find(
    ([a, b]) =>
      (a === providerA && b === providerB) ||
      (a === providerB && b === providerA),
  );
  return hit ? hit[2] : 0;
}

export function rivalry(derby: number): number {
  return 1 + (CONSTANTS.rivalry * derby) / (1 + derby);
}

export function interest(
  stakes: Readonly<Record<Prize, PrizeStakes>>,
  amp: number,
  close: number,
): Record<Prize, number> {
  const out = {} as Record<Prize, number>;
  for (const z of PRIZES) {
    const s = stakes[z];
    const stake =
      0.5 * Math.max(s.swing - s.swingFloor, 0) +
      0.25 * Math.max(s.range - s.rangeFloor, 0);
    out[z] = CONSTANTS.K * CONSTANTS.prizeValue[z] * stake * amp * close;
  }
  return out;
}

// This season's league results for one club, most recent first.
export function formFromResults(
  results: readonly FormResult[],
  teamId: string,
): Form {
  const outcomes = results
    .filter((r) => r.homeId === teamId || r.awayId === teamId)
    .sort((a, b) => Date.parse(b.kickoffTime) - Date.parse(a.kickoffTime))
    .map((r) => {
      const [own, other] =
        r.homeId === teamId
          ? [r.homeGoals, r.awayGoals]
          : [r.awayGoals, r.homeGoals];
      return own > other ? "W" : own === other ? "D" : "L";
    });
  const run = (kind: string) => {
    const i = outcomes.findIndex((o) => o !== kind);
    return i === -1 ? outcomes.length : i;
  };
  const points = { W: 3, D: 1, L: 0 } as const;
  return {
    winRun: run("W"),
    lossRun: run("L"),
    points5: outcomes.slice(0, 5).reduce((sum, o) => sum + points[o], 0),
    games5: Math.min(outcomes.length, 5),
  };
}

export function formBonus(club: {
  eloRank: number;
  position: number;
  form: Form;
}): number {
  const { winRun, lossRun, points5, games5 } = club.form;
  // Points from the last 5 only count once there are 5: one opening defeat
  // isn't a slump (a deliberate change from headline.py:187, #235).
  if (club.eloRank <= 6 && (lossRun >= 3 || (games5 >= 5 && points5 <= 3)))
    return CONSTANTS.slump;
  if (club.position <= 10 && (winRun >= 4 || points5 >= 13))
    return CONSTANTS.hot;
  return 0;
}

export function surpriseBonus(
  gameweek: number,
  position: number,
  eloRank: number,
): number {
  if (position > 7 || gameweek < CONSTANTS.surpriseFromGameweek) return 0;
  return Math.min(
    CONSTANTS.surpriseCap,
    CONSTANTS.surprisePerPlace * Math.max(0, eloRank - position),
  );
}

// earlier: this competition's Headlines this season, oldest first.
export function rotationPenalty(
  homeId: string,
  awayId: string,
  gameweek: number,
  earlier: readonly HeadlinePair[],
): number {
  const has = (h: HeadlinePair, c: string) => h.homeId === c || h.awayId === c;
  const recent = earlier.slice(-2);
  const allowance = (CONSTANTS.share * 2 * (gameweek - 1)) / 20;
  let penalty = 0;
  for (const c of [homeId, awayId]) {
    penalty -= CONSTANTS.rotation * recent.filter((h) => has(h, c)).length;
    penalty -=
      CONSTANTS.fatigue *
      Math.max(0, earlier.filter((h) => has(h, c)).length - allowance);
  }
  return penalty || 0;
}

// D2 tiebreaks: score, better single club, earliest kickoff, provider id.
export function compareRanked(
  a: Pick<
    RankedCandidate,
    "score" | "bestQualityPosition" | "kickoffTime" | "providerMatchId"
  >,
  b: Pick<
    RankedCandidate,
    "score" | "bestQualityPosition" | "kickoffTime" | "providerMatchId"
  >,
): number {
  return (
    b.score - a.score ||
    a.bestQualityPosition - b.bestQualityPosition ||
    a.kickoffTime.getTime() - b.kickoffTime.getTime() ||
    Number(a.providerMatchId) - Number(b.providerMatchId)
  );
}

export function scoreCandidates(input: {
  gameweek: number;
  clubs: readonly ScoreClub[];
  candidates: readonly ScoreCandidate[];
  stakes: Readonly<Record<string, Record<Prize, PrizeStakes>>>;
  earlierHeadlines: readonly HeadlinePair[];
}): RankedCandidate[] {
  const { gameweek, clubs, candidates, stakes, earlierHeadlines } = input;
  const byId = new Map(clubs.map((c) => [c.teamId, c]));
  const ranks = eloRanks(
    Object.fromEntries(clubs.map((c) => [c.teamId, c.rating])),
  );
  const club = (id: string) => {
    const c = byId.get(id);
    if (!c) throw new Error(`scoreCandidates: team ${id} is not in the table`);
    return { ...c, eloRank: ranks[id] };
  };

  return candidates
    .map((f): RankedCandidate => {
      const fixtureStakes = stakes[f.fixtureId];
      if (!fixtureStakes)
        throw new Error(
          `scoreCandidates: no simulated stakes for fixture ${f.fixtureId}`,
        );
      const h = club(f.homeId);
      const a = club(f.awayId);
      const qh = qualityPosition(
        gameweek,
        h.previousPosition,
        h.position,
        h.eloRank,
      );
      const qa = qualityPosition(
        gameweek,
        a.previousPosition,
        a.position,
        a.eloRank,
      );
      const close = closeness(qh, qa);
      const parts = interest(
        fixtureStakes,
        rivalry(derbyBonus(h.providerTeamId, a.providerTeamId)),
        close,
      );
      const terms = {
        quality: quality(qh, qa),
        mismatch: mismatch(close),
        form: Math.min(Math.max(formBonus(h), formBonus(a)), CONSTANTS.formCap),
        surprise: Math.max(
          surpriseBonus(gameweek, h.position, h.eloRank),
          surpriseBonus(gameweek, a.position, a.eloRank),
        ),
        rotation: rotationPenalty(
          f.homeId,
          f.awayId,
          gameweek,
          earlierHeadlines,
        ),
      };
      const score =
        terms.quality +
        PRIZES.reduce((s, z) => s + parts[z], 0) +
        terms.mismatch +
        terms.form +
        terms.surprise +
        terms.rotation;
      return {
        fixtureId: f.fixtureId,
        providerMatchId: f.providerMatchId,
        kickoffTime: f.kickoffTime,
        score,
        closeness: close,
        interest: parts,
        bestQualityPosition: Math.min(qh, qa),
        ...terms,
      };
    })
    .sort(compareRanked);
}
