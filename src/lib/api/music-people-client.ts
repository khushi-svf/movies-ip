/**
 * Browser-side calls to the Music IP routes used by "Add person"
 * (src/app/api/music-people/**). These hit this app's own server, which
 * holds the Music key; nothing here talks to Music IP directly.
 * Only called on a user's click — never on page load.
 */

export interface MusicSearchResult {
  id: string;
  name: string;
  aliases: string[];
  instagram_url?: string | null;
  facebook_url?: string | null;
  linked_movie_people?: { id: string; name: string }[];
}

export interface LinkedPerson {
  id: string;
  name: string;
  role: "actor" | "director" | "both" | null;
  display_name: string;
  music_person_id: string | null;
  music_name: string | null;
  music_synced_at: string | null;
  link_status: "linked" | "needs_review" | "unlinked";
}

export class MusicLinkError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown>) {
    super(message);
  }
}

async function call<T>(path: string, init?: { method?: "GET" | "POST"; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/music-people${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  // 409 from create carries candidates; callers handle it from the body.
  if (!res.ok && !(res.status === 409 && body.status === "candidates")) {
    throw new MusicLinkError(typeof body.error === "string" ? body.error : `Request failed (${res.status})`, res.status, body);
  }
  return body as T;
}

/** Same-origin redirect to the person's page in Music IP ("Edit in Music IP"). */
export const musicEditUrl = (musicPersonId: string) => `/api/music-people/open/${musicPersonId}`;

export async function searchMusic(q: string): Promise<MusicSearchResult[]> {
  return (await call<{ people: MusicSearchResult[] }>(`/search?q=${encodeURIComponent(q)}`)).people;
}

export type CreateInMusicResult =
  | { status: "created"; music: MusicSearchResult }
  | { status: "exists"; music: MusicSearchResult }
  | { status: "candidates"; candidates: MusicSearchResult[] };

/** Add a person to Music IP (only after a search found no match). */
export async function createInMusic(input: { name: string; force?: boolean }): Promise<CreateInMusicResult> {
  return call("/create", { method: "POST", body: input });
}

/** Add a Movie IP person linked to this Music person. */
export async function addLinkedPerson(musicPersonId: string, role?: "actor" | "director" | "both"): Promise<LinkedPerson> {
  return (await call<{ person: LinkedPerson }>("/add-person", { method: "POST", body: { musicPersonId, role } })).person;
}
