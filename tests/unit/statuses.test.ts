import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allowedNext, canTransition, SOURCES, STATUSES, type Status } from "@/lib/statuses";

// The agreed table, written out in full so any change to lib/statuses.ts shows up here.
const expected: Record<Status, Status[]> = {
  new: ["contacted", "closed_lost"],
  contacted: ["qualified", "closed_lost"],
  qualified: ["closed_won", "closed_lost"],
  closed_lost: ["contacted"],
  closed_won: ["contacted"],
};

describe("status transitions", () => {
  it.each(STATUSES)("allowedNext(%s) matches the agreed table", (from) => {
    expect(allowedNext(from)).toEqual(expected[from]);
  });

  it("every pair of statuses follows the table", () => {
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected[from].includes(to));
      }
    }
  });

  it("a closed lead, won or lost, can be reopened as contacted when the person comes back", () => {
    expect(allowedNext("closed_won")).toEqual(["contacted"]);
    expect(canTransition("closed_won", "contacted")).toBe(true);
    expect(canTransition("closed_lost", "contacted")).toBe(true);
    expect(canTransition("closed_won", "new")).toBe(false);
    expect(canTransition("closed_won", "closed_lost")).toBe(false);
  });

  it("no status skips straight to closed_won from new", () => {
    expect(canTransition("new", "closed_won")).toBe(false);
    expect(canTransition("new", "qualified")).toBe(false);
  });
});

// The same lists live in the database's check constraints. A value added in only one place
// would pass validation and then fail in the database as a 500.
describe("lib/statuses.ts matches the check constraints in supabase/migrations", () => {
  const sql = readdirSync("supabase/migrations")
    .sort()
    .map((f) => readFileSync(`supabase/migrations/${f}`, "utf8"))
    .join("\n");

  // the values in the newest "<column> in ('a', 'b', ...)"
  const allowedInSql = (column: string) => {
    const lists = [...sql.matchAll(new RegExp(String.raw`\b${column} in \(([^)]*)\)`, "g"))];
    return [...lists.at(-1)![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  };

  it("sources", () => expect(allowedInSql("source")).toEqual([...SOURCES]));
  it("statuses", () => expect(allowedInSql("status")).toEqual([...STATUSES]));
});
