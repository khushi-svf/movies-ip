// @vitest-environment node
import { describe, expect, it } from "vitest";
import { planSyncUpdates } from "@/lib/music-sync";
import type { MusicPerson } from "@/lib/music-people";

const NOW = "2026-11-17T00:00:00.000Z";
const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";
const M3 = "33333333-3333-4333-8333-333333333333";

const mp = (id: string, name: string, merged_into: string | null = null): MusicPerson => ({
  id,
  name,
  aliases: [],
  instagram_url: null,
  facebook_url: null,
  updated_at: NOW,
  merged_into,
});
const row = (id: string, music_person_id: string, music_name: string, link_status: "linked" | "needs_review" = "linked") => ({
  id,
  music_person_id,
  music_name,
  link_status,
});

describe("planSyncUpdates", () => {
  it("writes nothing when Music matches the cache", () => {
    expect(planSyncUpdates([row("p1", M1, "Dev")], new Map([[M1, mp(M1, "Dev")]]), new Set(), NOW)).toEqual([]);
  });

  it("renames when Music's name changed — every Movie row pointing at that person", () => {
    const music = new Map([[M1, mp(M1, "Dev Adhikari")]]);
    const ups = planSyncUpdates([row("p1", M1, "Dev"), row("p2", M1, "Dev")], music, new Set(), NOW);
    expect(ups).toEqual([
      { id: "p1", kind: "renamed", values: { music_name: "Dev Adhikari", music_synced_at: NOW, link_status: "linked" } },
      { id: "p2", kind: "renamed", values: { music_name: "Dev Adhikari", music_synced_at: NOW, link_status: "linked" } },
    ]);
  });

  it("marks needs_review (keeping the cached name) when Music no longer has the id", () => {
    const ups = planSyncUpdates([row("p1", M1, "Dev")], new Map(), new Set([M1]), NOW);
    expect(ups).toEqual([{ id: "p1", kind: "missing", values: { link_status: "needs_review" } }]);
    // already flagged → no repeat write
    expect(planSyncUpdates([row("p1", M1, "Dev", "needs_review")], new Map(), new Set([M1]), NOW)).toEqual([]);
  });

  it("restores a needs_review row when Music returns the id again", () => {
    const ups = planSyncUpdates([row("p1", M1, "Dev", "needs_review")], new Map([[M1, mp(M1, "Dev")]]), new Set(), NOW);
    expect(ups[0]).toMatchObject({ kind: "restored", values: { link_status: "linked" } });
  });

  it("moves links to the merge survivor, following chains", () => {
    const music = new Map([
      [M1, mp(M1, "Dev", M2)],
      [M2, mp(M2, "Dev A", M3)],
      [M3, mp(M3, "Dev Adhikari")],
    ]);
    const ups = planSyncUpdates([row("p1", M1, "Dev")], music, new Set(), NOW);
    expect(ups).toEqual([
      {
        id: "p1",
        kind: "relinked",
        values: { music_person_id: M3, music_name: "Dev Adhikari", music_synced_at: NOW, link_status: "linked" },
      },
    ]);
  });

  it("flags for review when the survivor is unknown or the merge loops", () => {
    expect(planSyncUpdates([row("p1", M1, "Dev")], new Map([[M1, mp(M1, "Dev", M2)]]), new Set([M2]), NOW)[0].kind).toBe(
      "missing"
    );
    const loop = new Map([
      [M1, mp(M1, "a", M2)],
      [M2, mp(M2, "b", M1)],
    ]);
    expect(planSyncUpdates([row("p1", M1, "a")], loop, new Set(), NOW)[0].kind).toBe("missing");
  });
});
