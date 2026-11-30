import { describe, expect, inject, it } from "vitest";
import { GET, POST } from "@/app/api/leads/route";
import { PATCH } from "@/app/api/leads/[id]/route";
import { call, testPhone } from "./helpers";

const { active: key } = inject("testKeys");
let n = 80; // phones 80..99 for this file

async function newLead(source = "referral") {
  const res = await call(POST, {
    method: "POST",
    key,
    body: { name: `List Test ${n}`, phone: testPhone(n++).input, source },
  });
  return res.json.data.id as string;
}
const list = (query = "") => call(GET, { key, query });

// Follows next_cursor to the end and returns every id seen, in order.
async function walk(query: string) {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const res = await list(`?${query}${cursor ? `&cursor=${cursor}` : ""}`);
    expect(res.status).toBe(200);
    ids.push(...res.json.data.map((l: { id: string }) => l.id));
    cursor = res.json.next_cursor;
    pages++;
  } while (cursor && pages < 1000);
  return ids;
}

describe("GET /api/leads", () => {
  it("pages through everything newest first, with no repeats and a null cursor at the end", async () => {
    const created: string[] = [];
    for (let i = 0; i < 7; i++) created.push(await newLead());

    const ids = await walk("limit=3");
    expect(new Set(ids).size).toBe(ids.length);
    const ours = ids.filter((id) => created.includes(id));
    expect(ours).toEqual([...created].reverse()); // newest first
  });

  it("a lead created mid-scroll doesn't shift the next page", async () => {
    for (let i = 0; i < 4; i++) await newLead();
    const page1 = await list("?limit=2");
    expect(page1.json.data).toHaveLength(2);
    const late = await newLead();
    const page2 = await list(`?limit=2&cursor=${page1.json.next_cursor}`);

    const p1 = page1.json.data.map((l: { id: string }) => l.id);
    const p2 = page2.json.data.map((l: { id: string }) => l.id);
    expect(p2).not.toContain(late);
    expect(p2.some((id: string) => p1.includes(id))).toBe(false);
  });

  it("filters by status and by source", async () => {
    const id = await newLead("facebook");
    await call(PATCH, { method: "PATCH", key, body: { status: "contacted" }, params: { id } });

    const byStatus = await walk("status=contacted&limit=100");
    expect(byStatus).toContain(id);
    const statusPage = await list("?status=contacted&limit=100");
    expect(statusPage.json.data.every((l: { status: string }) => l.status === "contacted")).toBe(true);

    const sourcePage = await list("?source=facebook&status=contacted&limit=100");
    expect(sourcePage.json.data.every((l: { source: string; status: string }) => l.source === "facebook" && l.status === "contacted")).toBe(true);
  });

  it("defaults to at most 20 per page and returns no internal fields", async () => {
    const res = await list();
    expect(res.json.data.length).toBeLessThanOrEqual(20);
    for (const lead of res.json.data) expect(lead).not.toHaveProperty("seq");
  });

  it("the template advertised at GET / works when called literally", async () => {
    const res = await list("?status=&source=&limit=&cursor=");
    expect(res.status).toBe(200);
    expect(res.json.data.length).toBeLessThanOrEqual(20);
  });

  it("400 for a bad limit, filter or cursor", async () => {
    for (const q of ["?limit=101", "?limit=0", "?status=won", "?source=tiktok", "?cursor=garbage", "?staus=new"]) {
      const res = await list(q);
      expect(res.status, q).toBe(400);
      expect(res.json.error.code).toBe("invalid_query");
    }
  });

  it("401 without a key", async () => {
    expect((await call(GET)).status).toBe(401);
  });
});
