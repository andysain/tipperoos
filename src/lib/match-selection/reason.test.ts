import { describe, expect, it } from "vitest";
import {
  MAX_REASON_LENGTH,
  reasonLine,
  type ReasonClub,
  type ReasonInput,
} from "./reason";

// The D9 templates (ADR 0014), ported from research/headline-match/headline.py
// story() with issue #235's decision log D5 (clinch lines check every club)
// and D7 (worst-case lengths hand-built from the longest teams.name values).

type Prizes = { title: number; topFour: number; relegation: number };
const none: Prizes = { title: 0, topFour: 0, relegation: 0 };

// A 20-club table from a points column, highest first. Clubs are "Club n"
// unless renamed; everyone has `left` games left.
function table(
  points: number[],
  left = 10,
  names: Record<number, string> = {},
): ReasonClub[] {
  return points.map((p, k) => ({
    teamId: `t${k + 1}`,
    name: names[k + 1] ?? `Club ${k + 1}`,
    position: k + 1,
    points: p,
    gamesLeft: left,
    previousPosition: k + 1,
  }));
}

// 20 clubs, 2 points apart from 60 down to 22.
const spread = Array.from({ length: 20 }, (_, k) => 60 - 2 * k);

function input(
  over: Partial<ReasonInput> & { table: ReasonClub[] },
): ReasonInput {
  return {
    gameweek: 20,
    homeId: "t1",
    awayId: "t2",
    interest: none,
    contest: none,
    surprise: 0,
    ...over,
  };
}

describe("no clear story (largest prize interest under 1.5)", () => {
  it("positions and points gap", () => {
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t3",
          awayId: "t6",
          interest: { ...none, title: 1.49 },
        }),
      ),
    ).toBe("3rd v 6th, 6 pts apart");
  });

  it("a surprise club: the one furthest above last season's finish", () => {
    const t = table(spread);
    t[2].previousPosition = 12; // 3rd now, 12th last season: 9 places up
    t[9].previousPosition = 5;
    expect(
      reasonLine(
        input({ table: t, homeId: "t3", awayId: "t10", surprise: 1.5 }),
      ),
    ).toBe("Club 3 3rd, up from 12th last season");
  });

  it("no climb line when neither club climbed (#246 D6)", () => {
    const t = table(spread);
    t[2].previousPosition = 1; // 3rd now, 1st last season: fell
    t[9].previousPosition = 8; // 10th now, 8th last season: fell
    expect(
      reasonLine(
        input({ table: t, homeId: "t3", awayId: "t10", surprise: 1.5 }),
      ),
    ).toBe("3rd v 10th, 14 pts apart");
  });

  it("a promoted surprise club", () => {
    const t = table(spread);
    t[4].previousPosition = null;
    expect(
      reasonLine(input({ table: t, homeId: "t8", awayId: "t5", surprise: 1 })),
    ).toBe("Club 5 5th, newly promoted");
  });
});

describe("title", () => {
  const title = { ...none, title: 5 };

  it("a title six-pointer when the two clubs are racing each other", () => {
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t1",
          awayId: "t5",
          interest: title,
          contest: { ...none, title: 0.114 },
        }),
      ),
    ).toBe("Title six-pointer: 1st v 5th, 8 pts apart");
  });

  it("a title six-pointer between two top-three clubs, whatever the contest", () => {
    const t = table([60, 57, ...spread.slice(2)]);
    expect(
      reasonLine(
        input({ table: t, homeId: "t3", awayId: "t1", interest: title }),
      ),
    ).toBe("Title six-pointer: 3rd v 1st, 4 pts apart");
  });

  it("no title six-pointer before GW13, shortcut or racing (#246 D8)", () => {
    const t = table([60, 57, ...spread.slice(2)]);
    expect(
      reasonLine(
        input({
          gameweek: 12,
          table: t,
          homeId: "t3",
          awayId: "t1",
          interest: title,
        }),
      ),
    ).toBe("3rd v 1st, 4 pts apart");
    expect(
      reasonLine(
        input({
          gameweek: 12,
          table: table(spread),
          homeId: "t1",
          awayId: "t5",
          interest: title,
          contest: { ...none, title: 0.114 },
        }),
      ),
    ).toBe("1st v 5th, 8 pts apart");
    expect(
      reasonLine(
        input({
          gameweek: 13,
          table: t,
          homeId: "t3",
          awayId: "t1",
          interest: title,
        }),
      ),
    ).toBe("Title six-pointer: 3rd v 1st, 4 pts apart");
  });

  it("before GW13 a single-club title line is positions and gap (#246 D8)", () => {
    expect(
      reasonLine(
        input({
          gameweek: 12,
          table: table(spread),
          homeId: "t1",
          awayId: "t9",
          interest: title,
        }),
      ),
    ).toBe("1st v 9th, 16 pts apart");
  });

  it("from GW13 the leader's lead, with games left only at 10 or fewer", () => {
    const t = table(spread, 10);
    expect(
      reasonLine(
        input({
          gameweek: 13,
          table: t,
          homeId: "t1",
          awayId: "t9",
          interest: title,
        }),
      ),
    ).toBe("Leaders Club 1 2 pts clear, 10 games left");
    expect(
      reasonLine(
        input({
          gameweek: 13,
          table: table(spread, 11),
          homeId: "t1",
          awayId: "t9",
          interest: title,
        }),
      ),
    ).toBe("Leaders Club 1 2 pts clear");
  });

  it("a leader level on points with 2nd, games left in the run-in", () => {
    const runIn = table([60, 60, ...spread.slice(2)], 9);
    const line = reasonLine(
      input({ table: runIn, homeId: "t9", awayId: "t1", interest: title }),
    );
    expect(line).toBe("Leaders Club 1 level with 2nd, 9 games left");
    expect(line.length).toBe(43);
  });

  it("a leader level on points with 2nd", () => {
    const t = table([60, 60, ...spread.slice(2)], 12);
    expect(
      reasonLine(
        input({ table: t, homeId: "t9", awayId: "t1", interest: title }),
      ),
    ).toBe("Leaders Club 1 level with 2nd");
  });

  it("a chaser's gap to the leader", () => {
    expect(
      reasonLine(
        input({
          table: table(spread, 12),
          homeId: "t2",
          awayId: "t9",
          interest: title,
        }),
      ),
    ).toBe("Club 2 2nd, 2 pts behind Club 1");
    const level = table([60, 60, ...spread.slice(2)], 12);
    expect(
      reasonLine(
        input({ table: level, homeId: "t2", awayId: "t9", interest: title }),
      ),
    ).toBe("Club 2 2nd, level with Club 1");
  });

  describe("clinch lines (decision log D5)", () => {
    // Run-in: leader 85, 2nd 77, everyone else far behind.
    const runIn = (
      second: number,
      secondLeft: number,
      thirdPoints = 70,
      thirdLeft = 3,
    ) => {
      const t = table(
        [
          85,
          second,
          thirdPoints,
          ...Array.from({ length: 17 }, (_, k) => 60 - k),
        ],
        3,
      );
      t[0].gamesLeft = 2;
      t[1].gamesLeft = secondLeft;
      t[2].gamesLeft = thirdLeft;
      return t;
    };

    it("must win: anything less leaves 2nd short, and nobody else can catch the leader", () => {
      // 2nd: draw max 77 + 1 + 3 x 2 = 84 < 85; win max 86. 3rd max 79.
      expect(
        reasonLine(
          input({
            gameweek: 36,
            table: runIn(77, 3),
            homeId: "t2",
            awayId: "t10",
            interest: title,
          }),
        ),
      ).toBe("Club 2 must win or Club 1 are champions");
    });

    it("not printed when a draw would still leave 2nd level on points", () => {
      // 2nd: draw max 78 + 1 + 6 = 85, level with the leader: goal difference could decide it.
      expect(
        reasonLine(
          input({
            gameweek: 36,
            table: runIn(78, 3),
            homeId: "t2",
            awayId: "t10",
            interest: title,
          }),
        ),
      ).toBe("Club 2 2nd, 7 pts behind Club 1, 3 games left");
    });

    it("not printed when 3rd still has games in hand to catch the leader", () => {
      // 3rd: 76 + 3 x 4 = 88 >= 85.
      expect(
        reasonLine(
          input({
            gameweek: 36,
            table: runIn(77, 3, 76, 4),
            homeId: "t2",
            awayId: "t10",
            interest: title,
          }),
        ),
      ).toBe("Club 2 2nd, 8 pts behind Club 1, 3 games left");
    });

    it("the leader can clinch with a win when nobody else can reach leader + 3", () => {
      // Leader 85 + 3 = 88; 2nd max 78 + 9 = 87; opponent 10th max 54 + 6.
      const t = runIn(78, 3);
      expect(
        reasonLine(
          input({
            gameweek: 36,
            table: t,
            homeId: "t1",
            awayId: "t10",
            interest: title,
          }),
        ),
      ).toBe("Club 1 can clinch the title with a win");
    });

    it("no clinch when 2nd can still match leader + 3", () => {
      // 2nd max 79 + 9 = 88, not below 88.
      const t = runIn(79, 3);
      expect(
        reasonLine(
          input({
            gameweek: 36,
            table: t,
            homeId: "t1",
            awayId: "t10",
            interest: title,
          }),
        ),
      ).toBe("Leaders Club 1 6 pts clear, 2 games left");
    });
  });
});

describe("top four", () => {
  const four = { ...none, topFour: 3 };

  it("a top-four six-pointer", () => {
    const t = table([...spread.slice(0, 4), 54, ...spread.slice(5)]);
    expect(
      reasonLine(
        input({
          table: t,
          homeId: "t4",
          awayId: "t5",
          interest: four,
          contest: { ...none, topFour: 0.161 },
        }),
      ),
    ).toBe("Top-four six-pointer: 4th v 5th, level on points");
  });

  it("before GW9, positions and gap", () => {
    expect(
      reasonLine(
        input({
          gameweek: 8,
          table: table(spread),
          homeId: "t4",
          awayId: "t12",
          interest: four,
        }),
      ),
    ).toBe("4th v 12th, 16 pts apart");
  });

  it("both clubs in the top four: the lower one's gap above 5th (#246 D7)", () => {
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t1",
          awayId: "t4",
          interest: four,
        }),
      ),
    ).toBe("Club 4 4th, 2 pts above 5th");
    const level = table([...spread.slice(0, 4), 54, ...spread.slice(5)]);
    expect(
      reasonLine(
        input({ table: level, homeId: "t4", awayId: "t1", interest: four }),
      ),
    ).toBe("Club 4 4th, level with 5th");
  });

  it("one club outside the top four: that club, not the one nearer the line (#246 D7)", () => {
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t4",
          awayId: "t12",
          interest: four,
        }),
      ),
    ).toBe("Club 12 12th, 16 pts off the top four");
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t1",
          awayId: "t9",
          interest: four,
        }),
      ),
    ).toBe("Club 9 9th, 10 pts off the top four");
  });

  // GW13's shape: Bournemouth 5th v Brighton 3rd, one point apart (#246 D1-D2).
  const nearLine = table([
    ...spread.slice(0, 2),
    53,
    53,
    52,
    ...spread.slice(5),
  ]);

  it("two clubs near the line, close on points: a top-four race (#246 D1)", () => {
    expect(
      reasonLine(
        input({ table: nearLine, homeId: "t5", awayId: "t3", interest: four }),
      ),
    ).toBe("Top-four race: 5th v 3rd, 1 pt apart");
    // Same side of the line counts too.
    expect(
      reasonLine(
        input({ table: nearLine, homeId: "t3", awayId: "t4", interest: four }),
      ),
    ).toBe("Top-four race: 3rd v 4th, level on points");
  });

  it("race window edges: 3 pts still a race, 6th inside, 2nd outside (#246)", () => {
    const edges = table([60, 57, 56, 55, 54, 53, ...spread.slice(6)]);
    expect(
      reasonLine(
        input({ table: edges, homeId: "t3", awayId: "t6", interest: four }),
      ),
    ).toBe("Top-four race: 3rd v 6th, 3 pts apart");
    expect(
      reasonLine(
        input({ table: edges, homeId: "t2", awayId: "t5", interest: four }),
      ),
    ).toBe("Club 5 5th, 1 pt off the top four");
  });

  it("no race line before GW9, too far apart, or outside the window (#246)", () => {
    expect(
      reasonLine(
        input({
          gameweek: 8,
          table: nearLine,
          homeId: "t5",
          awayId: "t3",
          interest: four,
        }),
      ),
    ).toBe("5th v 3rd, 1 pt apart");
    // 3rd v 5th, 4 pts apart: one club's story.
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t3",
          awayId: "t5",
          interest: four,
        }),
      ),
    ).toBe("Club 5 5th, 2 pts off the top four");
    // 3rd v 7th within 3 pts: 7th is outside the window.
    const seventh = table([60, 58, 53, 53, 52, 51, 51, ...spread.slice(7)]);
    expect(
      reasonLine(
        input({ table: seventh, homeId: "t3", awayId: "t7", interest: four }),
      ),
    ).toBe("Club 7 7th, 2 pts off the top four");
  });

  it("a club outside it: its gap to 4th", () => {
    const t = table([...spread.slice(0, 4), 53, 53, ...spread.slice(6)]);
    expect(
      reasonLine(
        input({ table: t, homeId: "t15", awayId: "t6", interest: four }),
      ),
    ).toBe("Club 6 6th, 1 pt off the top four");
    const level = table([...spread.slice(0, 4), 54, ...spread.slice(5)]);
    expect(
      reasonLine(
        input({ table: level, homeId: "t15", awayId: "t5", interest: four }),
      ),
    ).toBe("Club 5 5th, level with 4th");
  });
});

describe("relegation", () => {
  const drop = { ...none, relegation: 3 };

  it("a relegation six-pointer", () => {
    const t = table([...spread.slice(0, 16), 29, ...spread.slice(17)]);
    expect(
      reasonLine(
        input({
          table: t,
          homeId: "t16",
          awayId: "t17",
          interest: drop,
          contest: { ...none, relegation: 0.148 },
        }),
      ),
    ).toBe("Relegation six-pointer: 16th v 17th, 1 pt apart");
  });

  it("two clubs near the drop line, close on points: a relegation battle, from GW1 (#246)", () => {
    const t = table([...spread.slice(0, 16), 29, 28, 27, 22]);
    expect(
      reasonLine(
        input({
          gameweek: 5,
          table: t,
          homeId: "t17",
          awayId: "t19",
          interest: drop,
        }),
      ),
    ).toBe("Relegation battle: 17th v 19th, 2 pts apart");
  });

  it("relegation window edges: 16th and 19th inside, 15th and 20th outside (#246)", () => {
    const t = table([...spread.slice(0, 14), 32, 31, 30, 29, 28, 27], 12);
    expect(
      reasonLine(
        input({ table: t, homeId: "t16", awayId: "t19", interest: drop }),
      ),
    ).toBe("Relegation battle: 16th v 19th, 3 pts apart");
    expect(
      reasonLine(
        input({ table: t, homeId: "t15", awayId: "t17", interest: drop }),
      ),
    ).toBe("Club 17 17th, 1 pt above the drop");
    expect(
      reasonLine(
        input({ table: t, homeId: "t18", awayId: "t20", interest: drop }),
      ),
    ).toBe("Club 18 1 pt from safety");
  });

  it("one game left is singular (#246 D4)", () => {
    expect(
      reasonLine(
        input({
          table: table(spread, 1),
          homeId: "t18",
          awayId: "t5",
          interest: drop,
        }),
      ),
    ).toBe("Club 18 2 pts from safety, 1 game left");
  });

  it("a club in the bottom three: its gap to safety", () => {
    expect(
      reasonLine(
        input({
          table: table(spread),
          homeId: "t18",
          awayId: "t5",
          interest: drop,
        }),
      ),
    ).toBe("Club 18 2 pts from safety, 10 games left");
    const level = table([...spread.slice(0, 17), 28, ...spread.slice(18)]);
    expect(
      reasonLine(
        input({ table: level, homeId: "t18", awayId: "t5", interest: drop }),
      ),
    ).toBe("Club 18 18th, level with 17th, 10 games left");
  });

  it("a club above it: its gap above the drop", () => {
    expect(
      reasonLine(
        input({
          table: table(spread, 12),
          homeId: "t5",
          awayId: "t16",
          interest: drop,
        }),
      ),
    ).toBe("Club 16 16th, 4 pts above the drop");
    const level = table([...spread.slice(0, 17), 28, ...spread.slice(18)], 12);
    expect(
      reasonLine(
        input({ table: level, homeId: "t5", awayId: "t17", interest: drop }),
      ),
    ).toBe("Club 17 17th, level with 18th");
  });
});

describe("length cap (56 characters, never truncated)", () => {
  const long = {
    1: "Brighton & Hove Albion",
    2: "Wolverhampton Wanderers",
    6: "Wolverhampton Wanderers",
    18: "Nottingham Forest",
  };

  it("a long must-win line falls back to positions and gap", () => {
    // "Wolverhampton Wanderers must win or Brighton & Hove Albion are champions" is 72.
    const t = table(
      [85, 77, 70, ...Array.from({ length: 17 }, (_, k) => 60 - k)],
      3,
      long,
    );
    t[0].gamesLeft = 2;
    const line = reasonLine(
      input({
        gameweek: 36,
        table: t,
        homeId: "t2",
        awayId: "t10",
        interest: { ...none, title: 5 },
      }),
    );
    expect(line).toBe("2nd v 10th, 23 pts apart");
    expect(line.length).toBe(24);
  });

  it("a long relegation line with games left falls back", () => {
    // "Wolverhampton Wanderers 17th, 2 pts above the drop, 10 games left" is 65.
    const t = table(spread, 10, { 17: "Wolverhampton Wanderers" });
    const line = reasonLine(
      input({
        table: t,
        homeId: "t17",
        awayId: "t5",
        interest: { ...none, relegation: 3 },
      }),
    );
    expect(line).toBe("17th v 5th, 24 pts apart");
    expect(line.length).toBe(24);
  });

  it("the longest lines that still fit are kept whole", () => {
    // 56 exactly would stay; these are the longest real-name lines under it.
    const a = reasonLine(
      input({
        table: table(spread, 12, long),
        homeId: "t6",
        awayId: "t14",
        interest: { ...none, topFour: 3 },
      }),
    );
    expect(a).toBe("Wolverhampton Wanderers 6th, 4 pts off the top four");
    expect(a.length).toBe(51);
    const b = reasonLine(
      input({
        table: table(spread, 9, long),
        homeId: "t18",
        awayId: "t3",
        interest: { ...none, relegation: 3 },
      }),
    );
    expect(b).toBe("Nottingham Forest 2 pts from safety, 9 games left");
    expect(b.length).toBe(49);
    expect(MAX_REASON_LENGTH).toBe(56);
  });
});

describe("every line, swept", () => {
  // Every template branch across real long names, gameweeks and fixtures.
  const names = {
    1: "Brighton & Hove Albion",
    2: "Wolverhampton Wanderers",
    3: "Nottingham Forest",
    4: "Manchester United",
    17: "Wolverhampton Wanderers",
    18: "Brighton & Hove Albion",
  };
  const lines: string[] = [];
  for (const gameweek of [2, 8, 9, 30, 37]) {
    for (const left of [1, 9, 10, 11]) {
      for (const [h, a] of [
        [1, 2],
        [2, 9],
        [4, 5],
        [6, 14],
        [16, 17],
        [18, 3],
        [1, 10],
      ]) {
        for (const interest of [
          none,
          { ...none, title: 5 },
          { ...none, topFour: 5 },
          { ...none, relegation: 5 },
        ]) {
          for (const c of [0, 0.5]) {
            for (const surprise of [0, 2]) {
              const t = table(spread, left, names);
              t[h - 1].previousPosition = 20;
              lines.push(
                reasonLine(
                  input({
                    gameweek,
                    table: t,
                    homeId: `t${h}`,
                    awayId: `t${a}`,
                    interest,
                    surprise,
                    contest: { title: c, topFour: c, relegation: c },
                  }),
                ),
              );
            }
          }
        }
      }
    }
  }

  it("never exceeds 56 characters", () => {
    expect(lines.filter((l) => l.length > 56).length).toBe(0);
    expect(lines.length).toBe(2240);
  });

  it("never uses betting language (CLAUDE.md word list)", () => {
    const banned = /\b(bet|bets|odds|wager|stake|stakes|payout|bookie)\b/i;
    expect(lines.filter((l) => banned.test(l))).toEqual([]);
  });
});
