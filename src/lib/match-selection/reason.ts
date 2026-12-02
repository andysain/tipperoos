// The Headline's one-line reason -- docs/adr/0014-headline-by-stakes-and-closeness.md
// D9, issue #235. Pure: no I/O. A port of research/headline-match/headline.py
// story() (206-281), minus every tag and the GW1 template (D9, D10). Clinch
// lines check the whole table, not just 2nd (#235 decision log D5).

import { PROMOTED_CLUB_SENTINEL_POSITION } from "./rules";
import { CONSTANTS } from "./score";
import type { Prize } from "./simulate";

export const MAX_REASON_LENGTH = 56;
const STORY_MINIMUM = 1.5; // below this much prize interest, there is no race story
const LAST_SINGLE_CLUB_FREE_GAMEWEEK = 8; // too early for top-four talk (relegation has no gate)
const LAST_TITLE_FREE_GAMEWEEK = 12; // too early for any title talk, a third of the season (#246 D8)
const GAMES_LEFT_FROM = 10;
// Two clubs both within RACE_WINDOW places either side of a line (positions
// 3-6 around the top four, 16-19 around the drop) and RACE_MAX_GAP points
// (one win) apart are racing over it, even when the model's contest says
// they aren't racing each other (#246 D1).
const RACE_WINDOW = 2;
const RACE_MAX_GAP = 3;
const STORY_ORDER: readonly Prize[] = ["title", "relegation", "topFour"];

export interface ReasonClub {
  teamId: string;
  name: string; // teams.display_name, the short club name (#246 D9)
  position: number;
  points: number;
  gamesLeft: number; // remaining fixtures, this one included
  previousPosition: number | null; // null = promoted
}

export interface ReasonInput {
  gameweek: number;
  table: readonly ReasonClub[]; // the whole league
  homeId: string;
  awayId: string;
  interest: Readonly<Record<Prize, number>>; // from scoreCandidates
  contest: Readonly<Record<Prize, number>>; // raw, from simulateSeason
  surprise: number; // from scoreCandidates
}

export function ordinal(n: number): string {
  const suffix =
    n % 100 >= 10 && n % 100 <= 20
      ? "th"
      : (({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ??
        "th");
  return `${n}${suffix}`;
}

function pts(n: number): string {
  return `${n} pt${n === 1 ? "" : "s"}`;
}

function apart(a: number, b: number): string {
  const d = Math.abs(a - b);
  return d === 0 ? "level on points" : `${pts(d)} apart`;
}

function left(club: ReasonClub): string {
  return club.gamesLeft <= GAMES_LEFT_FROM
    ? `, ${club.gamesLeft} game${club.gamesLeft === 1 ? "" : "s"} left`
    : "";
}

function positionsAndGap(h: ReasonClub, a: ReasonClub): string {
  return `${ordinal(h.position)} v ${ordinal(a.position)}, ${apart(h.points, a.points)}`;
}

const maxPoints = (c: ReasonClub) => c.points + 3 * c.gamesLeft;

function story(input: ReasonInput): string {
  const { gameweek, table, homeId, awayId, interest, contest, surprise } =
    input;
  const byId = new Map(table.map((c) => [c.teamId, c]));
  const atPosition = (p: number) => {
    const c = table.find((x) => x.position === p);
    if (!c) throw new Error(`reasonLine: no club in position ${p}`);
    return c;
  };
  const h = byId.get(homeId);
  const a = byId.get(awayId);
  if (!h || !a)
    throw new Error(
      `reasonLine: fixture ${homeId} v ${awayId} is not in the table`,
    );
  const plain = positionsAndGap(h, a);
  // `line` is the last position on the good side: 4 for the top four, 17 for safety.
  const nearer = (line: number) =>
    Math.abs(a.position - line - 0.5) < Math.abs(h.position - line - 0.5)
      ? a
      : h;
  const racingOver = (line: number) =>
    [h, a].every(
      (c) =>
        c.position > line - RACE_WINDOW && c.position <= line + RACE_WINDOW,
    ) && Math.abs(h.points - a.points) <= RACE_MAX_GAP;

  // The prize with the most interest carries the story (headline.py VALUE order breaks a tie).
  const z = STORY_ORDER.reduce((best, p) =>
    interest[p] > interest[best] ? p : best,
  );
  if (interest[z] < STORY_MINIMUM) {
    if (surprise >= 1) {
      const climb = (c: ReasonClub) =>
        c.position - (c.previousPosition ?? PROMOTED_CLUB_SENTINEL_POSITION);
      const c = climb(a) < climb(h) ? a : h;
      // Only a club that actually climbed has this story (#246 D6).
      if (climb(c) >= 0) return plain;
      return `${c.name} ${ordinal(c.position)}, ${c.previousPosition === null ? "newly promoted" : `up from ${ordinal(c.previousPosition)} last season`}`;
    }
    return plain;
  }
  const racing = contest[z] >= CONSTANTS.contestCutoff[z];
  const early = gameweek <= LAST_SINGLE_CLUB_FREE_GAMEWEEK;

  if (z === "title") {
    if (gameweek <= LAST_TITLE_FREE_GAMEWEEK) return plain;
    if (racing || (h.position <= 3 && a.position <= 3))
      return `Title six-pointer: ${plain}`;
    const leader = atPosition(1);
    // "X must win or the leader are champions": anything but a win leaves X
    // short, X can still get there with a win, and nobody else can.
    for (const x of [h, a]) {
      if (x === leader) continue;
      const others = table.filter((c) => c !== leader && c !== x);
      if (
        x.points + 1 + 3 * (x.gamesLeft - 1) < leader.points &&
        maxPoints(x) >= leader.points &&
        others.every((c) => maxPoints(c) < leader.points)
      )
        return `${x.name} must win or ${leader.name} are champions`;
    }
    if (leader === h || leader === a) {
      const opponent = leader === h ? a : h;
      const reach = (c: ReasonClub) =>
        c === opponent ? maxPoints(c) - 3 : maxPoints(c);
      if (table.every((c) => c === leader || reach(c) < leader.points + 3))
        return `${leader.name} can clinch the title with a win`;
      const lead = leader.points - atPosition(2).points;
      return lead === 0
        ? `Leaders ${leader.name} level with 2nd${left(leader)}`
        : `Leaders ${leader.name} ${pts(lead)} clear${left(leader)}`;
    }
    const club = a.position < h.position ? a : h;
    const gap = leader.points - club.points;
    return `${club.name} ${ordinal(club.position)}, ${gap === 0 ? `level with ${leader.name}` : `${pts(gap)} behind ${leader.name}`}${left(club)}`;
  }

  if (z === "topFour") {
    if (racing) return `Top-four six-pointer: ${plain}`;
    if (early) return plain;
    if (racingOver(4)) return `Top-four race: ${plain}`;
    // The club the top four is in doubt for (#246 D7): the one outside it;
    // if both are inside, the lower; if both are outside, the nearer.
    const outside = [h, a].filter((c) => c.position > 4);
    const lower = a.position > h.position ? a : h;
    const club =
      outside.length === 1
        ? outside[0]
        : outside.length === 0
          ? lower
          : nearer(4);
    if (club.position <= 4) {
      const gap = club.points - atPosition(5).points;
      return `${club.name} ${ordinal(club.position)}, ${gap === 0 ? "level with 5th" : `${pts(gap)} above 5th`}`;
    }
    const gap = atPosition(4).points - club.points;
    return `${club.name} ${ordinal(club.position)}, ${gap === 0 ? "level with 4th" : `${pts(gap)} off the top four`}`;
  }

  if (racing) return `Relegation six-pointer: ${plain}`;
  const n = table.length;
  if (racingOver(n - 3)) return `Relegation battle: ${plain}`;
  // The club nearest the drop line carries the story.
  const club = nearer(n - 3);
  if (club.position > n - 3) {
    const gap = atPosition(n - 3).points - club.points;
    return gap === 0
      ? `${club.name} ${ordinal(club.position)}, level with ${ordinal(n - 3)}${left(club)}`
      : `${club.name} ${pts(gap)} from safety${left(club)}`;
  }
  const gap = club.points - atPosition(n - 2).points;
  return `${club.name} ${ordinal(club.position)}, ${gap === 0 ? `level with ${ordinal(n - 2)}` : `${pts(gap)} above the drop`}${left(club)}`;
}

// Never truncated: a line over the cap falls back to positions and gap (D9).
export function reasonLine(input: ReasonInput): string {
  const line = story(input);
  if (line.length <= MAX_REASON_LENGTH) return line;
  const h = input.table.find((c) => c.teamId === input.homeId)!;
  const a = input.table.find((c) => c.teamId === input.awayId)!;
  return positionsAndGap(h, a);
}
