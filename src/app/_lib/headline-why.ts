// The Headline's "why this match" story (issue #237, ADR 0014 D9): the
// stored reason line plus the two runners-up from the selection record.
// Kept outside src/lib/** on purpose -- a display derivation, not a rule.

/**
 * How far behind the Headline (in v5 score points) a runner-up can finish
 * before its bar reads empty. The stored scores are relative ratings, often
 * negative (staging GW13: +0.96, -1.73, -5.31), so a share of the Headline's
 * score means nothing; a gap on a fixed scale does. Chosen by the owner in
 * #237's design review.
 */
export const GAP_SCALE = 6;

export interface HeadlineContender {
  /** "Home v Away", from teams.name. */
  label: string;
  /** 1 = level with the Headline, 0 = GAP_SCALE or more behind it. */
  closeness: number;
  /** This week's Random match, which can also have been in the running. */
  isRandomPick: boolean;
}

export interface HeadlineWhy {
  /** Plain text -- render as a React text node, never as HTML. */
  reason: string;
  /** "Home v Away" for the Headline's own bar, short club names. */
  headlineLabel: string;
  contenders: HeadlineContender[];
}

interface Ranked {
  fixtureId: string;
  score: number;
}

/** top3 from a `gameweeks.match_1_selection` record, or [] for a fallback,
 *  missing or malformed one. The column is free-form jsonb, so check it. */
function ranked(selection: unknown): Ranked[] {
  const top3 = (selection as { top3?: unknown } | null)?.top3;
  if (!Array.isArray(top3)) return [];
  const rows = top3.filter(
    (r): r is Ranked =>
      typeof r?.fixtureId === "string" && Number.isFinite(r?.score),
  );
  return rows.length === top3.length ? rows : [];
}

/** The runner-up match ids, for the loaders to fetch alongside the slots. */
export function contenderIds(selection: unknown): string[] {
  return ranked(selection)
    .slice(1)
    .map((r) => r.fixtureId);
}

export function buildHeadlineWhy(
  reason: string | null,
  selection: unknown,
  labelFor: (matchId: string) => string | null,
  randomMatchId: string | null,
  /** The slot's match_1_id: a record whose top entry isn't this match is
   *  out of step with the slot, so it gets no bars rather than wrong ones. */
  headlineMatchId: string,
): HeadlineWhy | null {
  if (!reason) return null;
  const all = ranked(selection);
  const [headline, ...rest] = all[0]?.fixtureId === headlineMatchId ? all : [];
  const contenders = rest.flatMap((r) => {
    const label = labelFor(r.fixtureId);
    if (!label) return [];
    const gap = headline.score - r.score;
    return [
      {
        label,
        closeness: Math.min(1, Math.max(0, 1 - gap / GAP_SCALE)),
        isRandomPick: r.fixtureId === randomMatchId,
      },
    ];
  });
  return {
    reason,
    headlineLabel: labelFor(headlineMatchId) ?? "",
    contenders,
  };
}
