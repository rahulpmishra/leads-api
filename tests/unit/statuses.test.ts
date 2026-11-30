import { describe, expect, it } from "vitest";
import { allowedNext, canTransition, STATUSES, type Status } from "@/lib/statuses";

// The agreed table, written out in full so any change to lib/statuses.ts shows up here.
const expected: Record<Status, Status[]> = {
  new: ["contacted", "closed_lost"],
  contacted: ["qualified", "closed_lost"],
  qualified: ["closed_won", "closed_lost"],
  closed_lost: ["contacted"],
  closed_won: [],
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

  it("closed_won is final and a lost lead can be reopened", () => {
    expect(allowedNext("closed_won")).toEqual([]);
    expect(canTransition("closed_lost", "contacted")).toBe(true);
  });

  it("no status skips straight to closed_won from new", () => {
    expect(canTransition("new", "closed_won")).toBe(false);
    expect(canTransition("new", "qualified")).toBe(false);
  });
});
