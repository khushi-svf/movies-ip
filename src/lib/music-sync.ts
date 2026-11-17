/**
 * music-sync.ts
 * ─────────────────────────────────────────────────────────────
 * Daily refresh of the Music IP names cached on linked Movie people.
 * SERVER ONLY — runs with the service-role client (no user session), from
 * the daily Vercel Cron route.
 *
 *   1. Ask Music for people changed since the last successful run
 *      (?updated_since=<that run's started_at>, paged).
 *   2. Look up every Music id that Movie rows point at (?ids=, 200 a time)
 *      — catches people Music deleted or merged without announcing it, and
 *      fills names on the very first run.
 *   3. Only then write: new names, merge survivors, needs_review for ids
 *      Music no longer returns, back to linked for ids that reappear.
 *
 * All Music calls happen before any write, so if Music is down nothing
 * changes: the cached names stay, the run is logged as failed, and the
 * next run asks again from the same watermark.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getMusicPeople,
  listMusicPeopleUpdatedSince,
  musicErrorMessage,
  MusicApiError,
  type MusicPerson,
} from "@/lib/music-people";

const PAGE = 1000;
const WRITE_CONCURRENCY = 10;
const MAX_UPDATED_PAGES = 200; // 100k changes — a runaway guard, not a real limit
const STALE_RUN_MS = 15 * 60 * 1000;

export interface SyncSummary {
  runId: string | null;
  status: "success" | "failed" | "skipped";
  updatedSince: string | null;
  changedSeen: number;
  renamed: number;
  relinked: number;
  missing: number;
  restored: number;
  error?: string;
}

type LinkedRow = {
  id: string;
  music_person_id: string;
  music_name: string | null;
  link_status: "linked" | "needs_review";
};

export type RowUpdate = {
  id: string;
  kind: "renamed" | "relinked" | "missing" | "restored";
  values: Record<string, unknown>;
};

async function loadLinkedRows(sb: SupabaseClient): Promise<LinkedRow[]> {
  const rows: LinkedRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from("people")
      .select("id, music_person_id, music_name, link_status")
      .not("music_person_id", "is", null)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`load linked people: ${error.message}`);
    rows.push(...((data ?? []) as LinkedRow[]));
    if (!data || data.length < PAGE) return rows;
  }
}

/**
 * Work out what each linked row should become, given what Music said.
 * Pure — exported for tests.
 *
 *   music:     every Music person we know about (from ?ids= and ?updated_since=)
 *   notFound:  ids Music did not return
 */
export function planSyncUpdates(
  rows: LinkedRow[],
  music: Map<string, MusicPerson>,
  notFound: Set<string>,
  now: string
): RowUpdate[] {
  // Follow merged_into to the surviving person (bounded, in case of a cycle).
  const survivor = (id: string): MusicPerson | null => {
    let p = music.get(id) ?? null;
    for (let hops = 0; p?.merged_into && hops < 5; hops++) {
      const next = music.get(p.merged_into.toLowerCase());
      if (!next) return null; // survivor unknown — treat as missing
      p = next;
    }
    return p && !p.merged_into ? p : null;
  };

  const updates: RowUpdate[] = [];
  for (const row of rows) {
    const id = row.music_person_id.toLowerCase();
    const current = music.get(id);

    if (current?.merged_into) {
      const s = survivor(id);
      if (s) {
        updates.push({
          id: row.id,
          kind: "relinked",
          values: { music_person_id: s.id.toLowerCase(), music_name: s.name, music_synced_at: now, link_status: "linked" },
        });
        continue;
      }
    }

    if (!current || current.merged_into || notFound.has(id)) {
      // Keep the cached name; a user decides what to do.
      if (row.link_status !== "needs_review") {
        updates.push({ id: row.id, kind: "missing", values: { link_status: "needs_review" } });
      }
      continue;
    }

    const restored = row.link_status === "needs_review";
    if (restored || row.music_name !== current.name) {
      updates.push({
        id: row.id,
        kind: restored ? "restored" : "renamed",
        values: { music_name: current.name, music_synced_at: now, link_status: "linked" },
      });
    }
  }
  return updates;
}

export async function runMusicPeopleSync(): Promise<SyncSummary> {
  const sb = createAdminClient();
  const empty = { changedSeen: 0, renamed: 0, relinked: 0, missing: 0, restored: 0 };

  // One run at a time. A "running" row older than STALE_RUN_MS is a run
  // that crashed before logging its end, so it doesn't block forever.
  const { data: running } = await sb
    .from("music_people_sync_runs")
    .select("id")
    .eq("status", "running")
    .gte("started_at", new Date(Date.now() - STALE_RUN_MS).toISOString())
    .limit(1);
  if (running?.length) {
    return { runId: null, status: "skipped", updatedSince: null, ...empty, error: "Another sync is running" };
  }

  const { data: last } = await sb
    .from("music_people_sync_runs")
    .select("started_at")
    .eq("status", "success")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const updatedSince: string | null = last?.started_at ?? null;

  const { data: run, error: runError } = await sb
    .from("music_people_sync_runs")
    .insert({ trigger: "cron", status: "running", updated_since: updatedSince })
    .select("id")
    .single();
  if (runError || !run) throw new Error(`could not log sync run: ${runError?.message}`);

  const finish = async (fields: Record<string, unknown>) => {
    const { error } = await sb
      .from("music_people_sync_runs")
      .update({ ...fields, finished_at: new Date().toISOString() })
      .eq("id", run.id);
    if (error) console.error("[music-sync] could not log run end:", error.message);
  };

  try {
    // ── Read everything from Music first ──
    const music = new Map<string, MusicPerson>();
    let changedSeen = 0;

    if (updatedSince) {
      let cursor: string | null = null;
      for (let page = 0; page < MAX_UPDATED_PAGES; page++) {
        const res = await listMusicPeopleUpdatedSince(updatedSince, cursor, 500);
        changedSeen += res.people.length;
        for (const p of res.people) music.set(p.id.toLowerCase(), p);
        cursor = res.next_cursor;
        if (!cursor) break;
      }
    }

    const rows = await loadLinkedRows(sb);
    const ids = [...new Set(rows.map((r) => r.music_person_id.toLowerCase()))];
    const looked = await getMusicPeople(ids);
    for (const p of looked.people) music.set(p.id.toLowerCase(), p);
    const notFound = new Set(looked.not_found);

    // Merge survivors we haven't seen yet
    for (let hop = 0; hop < 5; hop++) {
      const missingSurvivors = [...music.values()]
        .map((p) => p.merged_into?.toLowerCase())
        .filter((id): id is string => !!id && !music.has(id) && !notFound.has(id));
      if (!missingSurvivors.length) break;
      const more = await getMusicPeople(missingSurvivors);
      for (const p of more.people) music.set(p.id.toLowerCase(), p);
      for (const id of more.not_found) notFound.add(id);
    }

    // ── Then write ──
    const updates = planSyncUpdates(rows, music, notFound, new Date().toISOString());
    const failed: string[] = [];
    for (let i = 0; i < updates.length; i += WRITE_CONCURRENCY) {
      await Promise.all(
        updates.slice(i, i + WRITE_CONCURRENCY).map(async (u) => {
          const { error } = await sb.from("people").update(u.values).eq("id", u.id);
          if (error) failed.push(`${u.id}: ${error.message}`);
        })
      );
    }

    const count = (k: RowUpdate["kind"]) => updates.filter((u) => u.kind === k).length;
    const summary: SyncSummary = {
      runId: run.id,
      status: failed.length ? "failed" : "success",
      updatedSince,
      changedSeen,
      renamed: count("renamed"),
      relinked: count("relinked"),
      missing: count("missing"),
      restored: count("restored"),
      ...(failed.length ? { error: `${failed.length} row update(s) failed; first: ${failed[0]}` } : {}),
    };
    await finish({
      status: summary.status,
      changed_seen: summary.changedSeen,
      renamed: summary.renamed,
      relinked: summary.relinked,
      missing: summary.missing,
      restored: summary.restored,
      error: summary.error ?? null,
    });
    return summary;
  } catch (err) {
    const message = err instanceof MusicApiError ? musicErrorMessage(err) : err instanceof Error ? err.message : String(err);
    console.error("[music-sync] run failed:", err instanceof MusicApiError ? `${err.kind}: ${err.message}` : message);
    await finish({ status: "failed", error: message.slice(0, 500) });
    return { runId: run.id, status: "failed", updatedSince, ...empty, error: message };
  }
}
