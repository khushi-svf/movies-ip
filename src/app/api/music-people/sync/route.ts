import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { runMusicPeopleSync } from "@/lib/music-sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/music-people/sync
 * Daily Vercel Cron (see vercel.json): refresh the Music IP names cached on
 * linked people, and move links to the survivor when Music reports a merge.
 * Protected by CRON_SECRET only (Vercel sends it as a Bearer token). If
 * Music IP is down the cached names are kept, the run is logged as failed
 * in music_people_sync_runs, and the next run picks up from the last
 * successful one.
 */
async function isCronRequest(): Promise<boolean> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return false;
  return (await headers()).get("authorization") === `Bearer ${cronSecret}`;
}

export async function GET() {
  if (!(await isCronRequest())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    // 200 even when Music was down: the failure is logged and retried next run.
    return NextResponse.json(await runMusicPeopleSync());
  } catch (err) {
    console.error("[music-people/sync] cron run failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Sync could not start" }, { status: 500 });
  }
}
