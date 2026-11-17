/**
 * music-link.ts
 * ─────────────────────────────────────────────────────────────
 * Server helpers for the Music IP routes used by "Add person"
 * (src/app/api/music-people/{search,create,add-person,open}). SERVER ONLY.
 *
 * Who may use them: anyone who can edit people (permissions.ts:
 * person/edit — every role except viewer). Writes go through the signed-in
 * user's own Supabase client, so the people audit trigger records who
 * added the person, and the DB guard (sql/40_people_music_link.sql)
 * applies the same rule.
 */

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { canPerform } from "@/lib/permissions";
import type { UserRole } from "@/lib/types/database";
import { MusicApiError, musicErrorMessage, type MusicPerson } from "@/lib/music-people";

export const PERSON_LINK_COLUMNS =
  "id, name, role, display_name, music_person_id, music_name, music_synced_at, link_status";

export type PeopleEditorContext = { supabase: SupabaseClient; userId: string };

/** The signed-in, active user's client if they can edit people, else 401/403. */
export async function requirePeopleEditor(): Promise<PeopleEditorContext | { error: NextResponse }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const { data: profile } = await supabase
    .from("user_profiles")
    .select("role, is_active")
    .eq("id", user.id)
    .single();
  if (!profile?.is_active || !canPerform(profile.role as UserRole, "edit", "person")) {
    return { error: NextResponse.json({ error: "You don't have permission to manage Music IP links" }, { status: 403 }) };
  }
  return { supabase, userId: user.id };
}

/** JSON error response for a thrown error; Music failures get a readable message. */
export function errorResponse(err: unknown, context: string): NextResponse {
  if (err instanceof MusicApiError) {
    console.error(`[${context}] Music IP ${err.kind}: ${err.message}`);
    const status = err.kind === "bad_request" ? 400 : err.kind === "not_configured" ? 503 : 502;
    return NextResponse.json({ error: musicErrorMessage(err) }, { status });
  }
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[${context}]`, msg);
  return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
}

/** Postgres/PostgREST error → message safe to show the user. */
export function dbErrorMessage(error: { code?: string; message?: string }): string {
  if (error.code === "42501") return error.message ?? "Not allowed";
  if (error.code === "23505") return "A person with this name already exists in Movie IP";
  if (error.code === "PGRST116") return "Person not found";
  return "Database update failed";
}

export function linkValues(mp: MusicPerson) {
  return {
    music_person_id: mp.id.toLowerCase(),
    music_name: mp.name,
    music_synced_at: new Date().toISOString(),
    link_status: "linked" as const,
  };
}
