"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown, Flame, Shuffle } from "lucide-react";
import { FOCUS, T, TX } from "@/components/ui/tokens";
import type { HeadlineWhy } from "@/app/_lib/headline-why";

/**
 * The Headline's "why this match" row (issue #237, ADR 0014 D9), for the
 * ink header of both the Pick Board card and the reveal card. The row's
 * label is the reason itself; tapping it unfolds how close the next games
 * came, plus how the Headline is picked. Picked in #237's design review
 * over an info glyph and a bottom sheet (prototype branch
 * `prototype/headline-reason-237`).
 *
 * Everything from the database renders as React text nodes -- never HTML.
 */
export function HeadlineWhyDisclosure({
  why,
  headlineLabel,
  defaultOpen = false,
}: {
  why: HeadlineWhy;
  /** "Home v Away" for the Headline's own bar. */
  headlineLabel: string;
  /** Closed on the Pick Board (filing comes first); open on the reveal. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const rows = [
    { label: headlineLabel, closeness: 1, chosen: true, isRandomPick: false },
    ...why.contenders.map((c) => ({ ...c, chosen: false })),
  ];

  return (
    <div className="-mb-1 flex flex-col border-t border-paper/15">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={`flex min-h-11 w-full items-center gap-2 py-1.5 text-left ${T.caption} leading-snug ${
          open ? TX.onInk : `${TX.onInkMuted} hover:text-on-ink`
        } ${FOCUS} focus-visible:ring-offset-ink`}
      >
        <span className="min-w-0 flex-1">{why.reason}</span>
        <ChevronDown
          className={`size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden
        />
      </button>

      <div
        id={panelId}
        // Closed, the panel is out of the tab order and the a11y tree too.
        inert={!open}
        className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
        }`}
      >
        <div className="overflow-hidden">
          <div className="mb-2 flex flex-col gap-3 rounded-btn bg-paper/8 p-3">
            {why.contenders.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <p className={`${T.caption} font-semibold ${TX.onInkMuted}`}>
                  How close the next games came
                </p>
                <ul className="flex flex-col gap-1.5">
                  {rows.map((row) => {
                    const Icon = row.chosen
                      ? Flame
                      : row.isRandomPick
                        ? Shuffle
                        : null;
                    return (
                      <li
                        key={row.label}
                        className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-3"
                      >
                        <span
                          className={`flex min-w-0 items-start gap-1 ${T.caption} leading-snug ${
                            row.chosen ? `font-bold ${TX.onInk}` : TX.onInkMuted
                          }`}
                        >
                          {Icon ? (
                            <Icon
                              className="mt-[0.3em] size-[0.85em] shrink-0"
                              aria-hidden
                            />
                          ) : null}
                          <span>
                            {row.label}
                            {row.chosen ? (
                              <span className="sr-only"> (the Headline)</span>
                            ) : row.isRandomPick ? (
                              <span className="sr-only">
                                {" "}
                                (this week&apos;s Random match)
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <span
                          className="h-1.5 overflow-hidden rounded-badge bg-paper/12"
                          aria-hidden
                        >
                          <span
                            className={`block h-full rounded-badge ${
                              row.chosen ? "bg-on-ink" : "bg-on-ink-muted/60"
                            }`}
                            // A sliver even at zero, so an empty bar still
                            // reads as a bar rather than a missing one.
                            style={{
                              width: `${Math.max(6, Math.round(row.closeness * 100))}%`,
                            }}
                          />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
            <p className={`${T.caption} leading-snug ${TX.onInkMuted}`}>
              Each week the app picks the game with the most riding on it, at
              the top or the bottom of the table, where both teams have a real
              chance.{" "}
              <Link
                href="/how-it-works#headline"
                className={`${TX.onInk} underline decoration-paper/40 underline-offset-2 ${FOCUS} focus-visible:ring-offset-ink`}
              >
                How the Headline is picked
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
