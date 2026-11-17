/**
 * music-people.ts
 * ─────────────────────────────────────────────────────────────
 * Client for Music IP's shared people list (people_master), served at
 * <MUSIC_CATALOGUE_URL>/api/catalogue/people. SERVER ONLY — it sends
 * MUSIC_API_KEY, which must never reach the browser. Import it only from
 * route handlers and other server code.
 *
 *   MUSIC_CATALOGUE_URL   Music app base URL, e.g. https://music.example.com
 *   MUSIC_API_KEY         this app's key, sent as x-catalogue-key
 *   MUSIC_API_KEY_NEXT    optional; tried when MUSIC_API_KEY is refused
 *                         (key rotation — see Music's catalogue-keys.ts)
 *
 * Music responses are validated with zod, so a drifted payload fails as a
 * MusicApiError("bad_response") instead of writing bad data. Errors never
 * include the key or request headers.
 */

import { z } from "zod";

if (typeof window !== "undefined") {
  throw new Error("music-people.ts is server-only");
}

const TIMEOUT_MS = 5000;
export const SEARCH_MAX = 50;
export const IDS_MAX = 200; // Music's ?ids= limit per request
export const UPDATED_MAX = 1000;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Types ────────────────────────────────────────────────────
const nullableText = z
  .string()
  .nullish()
  .transform((v) => (v && v.trim() ? v.trim() : null));

export const musicPersonSchema = z.object({
  id: z.string().regex(UUID_RE),
  name: z.string().trim().min(1),
  aliases: z.array(z.string()).nullish().transform((v) => v ?? []),
  instagram_url: nullableText,
  facebook_url: nullableText,
  updated_at: z.string().nullish().transform((v) => v ?? null),
  // Not sent by Music yet. If Music starts merging people and reports the
  // survivor here, the daily sync moves links over to it.
  merged_into: z.string().regex(UUID_RE).nullish().transform((v) => v ?? null),
});
export type MusicPerson = z.infer<typeof musicPersonSchema>;

const searchResponse = z.object({ people: z.array(musicPersonSchema) });
const idsResponse = z.object({
  people: z.array(musicPersonSchema),
  not_found: z.array(z.string()).default([]),
});
const updatedResponse = z.object({
  people: z.array(musicPersonSchema),
  next_cursor: z.string().nullable().default(null),
});
const createdResponse = z.object({ person: musicPersonSchema });
const conflictResponse = z.union([
  z.object({ error: z.literal("exists"), person: musicPersonSchema }),
  z.object({ error: z.literal("possible_duplicates"), candidates: z.array(musicPersonSchema) }),
]);

export type MusicErrorKind =
  | "not_configured" // env vars missing
  | "unauthorized" // key refused (401/403)
  | "bad_request" // Music rejected our input (400)
  | "unavailable" // timeout, network error, 5xx
  | "bad_response"; // unexpected payload

export class MusicApiError extends Error {
  constructor(
    public kind: MusicErrorKind,
    message: string,
    public status?: number
  ) {
    super(message);
    this.name = "MusicApiError";
  }
}

// What users see. Detailed causes go to the server log only.
export function musicErrorMessage(err: unknown): string {
  if (!(err instanceof MusicApiError)) return "Music IP request failed";
  switch (err.kind) {
    case "not_configured":
      return "Music IP is not configured on this server";
    case "unauthorized":
      return "Music IP refused this app's key";
    case "bad_request":
      return err.message;
    case "unavailable":
      return "Music IP is not responding. Try again later.";
    case "bad_response":
      return "Music IP sent an unexpected response";
  }
}

// ── Transport ────────────────────────────────────────────────
function config() {
  const raw = process.env.MUSIC_CATALOGUE_URL?.trim();
  const keys = [process.env.MUSIC_API_KEY, process.env.MUSIC_API_KEY_NEXT]
    .map((k) => k?.trim())
    .filter((k): k is string => !!k);
  if (!raw || !keys.length) {
    throw new MusicApiError("not_configured", "MUSIC_CATALOGUE_URL / MUSIC_API_KEY not set");
  }
  // Accept either the app origin or a URL that already ends in the path.
  const base = raw.replace(/\/+$/, "").replace(/\/api\/catalogue\/people$/, "");
  return { endpoint: `${base}/api/catalogue/people`, origin: new URL(base).origin, keys };
}

/** Music IP's web address (origin), for "Edit in Music IP" links. */
export function musicAppOrigin(): string {
  return config().origin;
}

async function call(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown } = {}
): Promise<{ status: number; json: unknown }> {
  const { endpoint, keys } = config();
  const url = endpoint + path;

  for (let i = 0; i < keys.length; i++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method ?? "GET",
        headers: {
          "x-catalogue-key": keys[i],
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new MusicApiError("unavailable", timedOut ? "Music IP timed out" : "Music IP unreachable");
    }

    // Key refused: try the next key (rotation), else give up.
    if ((res.status === 401 || res.status === 403) && i < keys.length - 1) continue;
    if (res.status === 401 || res.status === 403) {
      throw new MusicApiError("unauthorized", "Music IP refused the key", res.status);
    }
    if (res.status >= 500) {
      throw new MusicApiError("unavailable", `Music IP responded ${res.status}`, res.status);
    }

    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      throw new MusicApiError("bad_response", `Music IP sent non-JSON (${res.status})`, res.status);
    }
    if (res.status === 400) {
      const msg = (json as { error?: unknown })?.error;
      throw new MusicApiError("bad_request", typeof msg === "string" ? msg : "Music IP rejected the request", 400);
    }
    return { status: res.status, json };
  }
  // Unreachable: the loop always returns or throws.
  throw new MusicApiError("unavailable", "Music IP unreachable");
}

function parse<T>(schema: z.ZodType<T>, json: unknown, what: string): T {
  const r = schema.safeParse(json);
  if (!r.success) {
    console.error(`[music-people] unexpected ${what} payload:`, r.error.issues.slice(0, 3));
    throw new MusicApiError("bad_response", `Unexpected ${what} response`);
  }
  return r.data;
}

function expectOk(status: number, what: string) {
  if (status !== 200) throw new MusicApiError("bad_response", `${what}: unexpected status ${status}`, status);
}

// ── API ──────────────────────────────────────────────────────

/** People whose name or alias contains the text, best match first. */
export async function searchMusicPeople(text: string, limit = 20): Promise<MusicPerson[]> {
  const q = text.replace(/\s+/g, " ").trim().slice(0, 100);
  if (!q) return [];
  const params = new URLSearchParams({ search: q, limit: String(Math.min(Math.max(limit, 1), SEARCH_MAX)) });
  const { status, json } = await call(`?${params}`);
  expectOk(status, "search");
  return parse(searchResponse, json, "search").people;
}

/** People by id (any number; sent 200 at a time). Unknown ids land in not_found. */
export async function getMusicPeople(ids: string[]): Promise<{ people: MusicPerson[]; not_found: string[] }> {
  const unique = [...new Set(ids.map((id) => id.trim().toLowerCase()).filter(Boolean))];
  const bad = unique.filter((id) => !UUID_RE.test(id));
  if (bad.length) throw new MusicApiError("bad_request", `Not a Music person id: ${bad[0]}`);

  const people: MusicPerson[] = [];
  const notFound: string[] = [];
  for (let i = 0; i < unique.length; i += IDS_MAX) {
    const chunk = unique.slice(i, i + IDS_MAX);
    const { status, json } = await call(`?ids=${chunk.join(",")}`);
    expectOk(status, "ids");
    const page = parse(idsResponse, json, "ids");
    people.push(...page.people);
    notFound.push(...page.not_found.map((id) => id.toLowerCase()));
  }
  return { people, not_found: notFound };
}

/** One person, or null when Music has no such id. */
export async function getMusicPerson(id: string): Promise<MusicPerson | null> {
  const { people } = await getMusicPeople([id]);
  return people[0] ?? null;
}

/** One page of people changed at or after `since`, oldest change first. */
export async function listMusicPeopleUpdatedSince(
  since: string,
  cursor: string | null,
  limit = 500
): Promise<{ people: MusicPerson[]; next_cursor: string | null }> {
  const params = new URLSearchParams({ updated_since: since, limit: String(Math.min(limit, UPDATED_MAX)) });
  if (cursor) params.set("cursor", cursor);
  const { status, json } = await call(`?${params}`);
  expectOk(status, "updated_since");
  return parse(updatedResponse, json, "updated_since");
}

export type CreateMusicPersonResult =
  | { status: "created"; person: MusicPerson }
  | { status: "exists"; person: MusicPerson } // exact name already in Music
  | { status: "candidates"; candidates: MusicPerson[] }; // similar names; resend with force to create anyway

/**
 * Add a person to Music IP. Music answers 409 when the exact name exists
 * (that person is returned) or when similar people exist (candidates,
 * unless force is set).
 */
export async function createMusicPerson(input: {
  name: string;
  aliases?: string[];
  sourceRef?: string;
  force?: boolean;
}): Promise<CreateMusicPersonResult> {
  const { status, json } = await call("", {
    method: "POST",
    body: {
      name: input.name,
      aliases: input.aliases ?? [],
      ...(input.sourceRef ? { source_ref: input.sourceRef.slice(0, 200) } : {}),
      force: input.force ?? false,
    },
  });
  if (status === 201 || status === 200) {
    return { status: "created", person: parse(createdResponse, json, "create").person };
  }
  if (status === 409) {
    const c = parse(conflictResponse, json, "create conflict");
    return c.error === "exists"
      ? { status: "exists", person: c.person }
      : { status: "candidates", candidates: c.candidates };
  }
  throw new MusicApiError("bad_response", `create: unexpected status ${status}`, status);
}
