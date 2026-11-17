// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMusicPerson,
  getMusicPeople,
  MusicApiError,
  musicAppOrigin,
  musicErrorMessage,
  searchMusicPeople,
} from "@/lib/music-people";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const person = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  aliases: [],
  instagram_url: null,
  facebook_url: null,
  updated_at: "2026-11-01T00:00:00Z",
  ...extra,
});
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.MUSIC_CATALOGUE_URL = "https://music.example.com/";
  process.env.MUSIC_API_KEY = "main-key";
  delete process.env.MUSIC_API_KEY_NEXT;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("music-people client", () => {
  it("searches with the key header and parses people", async () => {
    fetchMock.mockResolvedValue(json(200, { people: [person(A, " Dev ", { aliases: null })] }));
    const res = await searchMusicPeople("  dev  ", 5);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://music.example.com/api/catalogue/people?search=dev&limit=5");
    expect(init.headers["x-catalogue-key"]).toBe("main-key");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(res).toEqual([expect.objectContaining({ id: A, name: "Dev", aliases: [], merged_into: null })]);
  });

  it("accepts a base URL that already ends in the catalogue path", () => {
    process.env.MUSIC_CATALOGUE_URL = "https://music.example.com/api/catalogue/people";
    expect(musicAppOrigin()).toBe("https://music.example.com");
  });

  it("retries with MUSIC_API_KEY_NEXT when the main key is refused", async () => {
    process.env.MUSIC_API_KEY_NEXT = "next-key";
    fetchMock
      .mockResolvedValueOnce(json(401, { error: "Unauthorized" }))
      .mockResolvedValueOnce(json(200, { people: [] }));
    await searchMusicPeople("x");
    expect(fetchMock.mock.calls.map((c) => c[1].headers["x-catalogue-key"])).toEqual(["main-key", "next-key"]);
  });

  it("reports a refused key without leaking it", async () => {
    fetchMock.mockResolvedValue(json(401, { error: "Unauthorized" }));
    const err = await searchMusicPeople("x").catch((e) => e);
    expect(err).toBeInstanceOf(MusicApiError);
    expect(err.kind).toBe("unauthorized");
    expect(`${err.message} ${musicErrorMessage(err)}`).not.toContain("main-key");
  });

  it("treats timeouts and 5xx as unavailable", async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("t"), { name: "TimeoutError" }));
    expect((await searchMusicPeople("x").catch((e) => e)).kind).toBe("unavailable");
    fetchMock.mockResolvedValueOnce(json(503, {}));
    expect((await searchMusicPeople("x").catch((e) => e)).kind).toBe("unavailable");
  });

  it("rejects an unexpected payload", async () => {
    fetchMock.mockResolvedValue(json(200, { people: [{ id: "nope", name: "" }] }));
    expect((await searchMusicPeople("x").catch((e) => e)).kind).toBe("bad_response");
  });

  it("not configured → not_configured, no request", async () => {
    delete process.env.MUSIC_API_KEY;
    expect((await searchMusicPeople("x").catch((e) => e)).kind).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("looks ids up 200 at a time and collects not_found", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    fetchMock
      .mockResolvedValueOnce(json(200, { people: [person(ids[0], "First")], not_found: [ids[1]] }))
      .mockResolvedValueOnce(json(200, { people: [], not_found: [ids[249].toUpperCase()] }));
    const res = await getMusicPeople(ids);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0].split("ids=")[1].split(",")).toHaveLength(200);
    expect(res.people.map((p) => p.name)).toEqual(["First"]);
    expect(res.not_found).toEqual([ids[1], ids[249]]);
  });

  it("refuses non-uuid ids before calling Music", async () => {
    expect((await getMusicPeople(["NEW"]).catch((e) => e)).kind).toBe("bad_request");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("create: 201 created, 409 exists, 409 candidates", async () => {
    fetchMock.mockResolvedValueOnce(json(201, { person: person(A, "Dev") }));
    expect(await createMusicPerson({ name: "Dev", sourceRef: "movie-ip:people:x" })).toEqual({
      status: "created",
      person: expect.objectContaining({ id: A }),
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      name: "Dev",
      aliases: [],
      source_ref: "movie-ip:people:x",
      force: false,
    });

    fetchMock.mockResolvedValueOnce(json(409, { error: "exists", message: "m", person: person(A, "Dev") }));
    expect((await createMusicPerson({ name: "dev" })).status).toBe("exists");

    fetchMock.mockResolvedValueOnce(
      json(409, { error: "possible_duplicates", message: "m", candidates: [person(A, "Dev"), person(B, "Deb")] })
    );
    const c = await createMusicPerson({ name: "Devv" });
    expect(c.status === "candidates" && c.candidates.map((p) => p.name)).toEqual(["Dev", "Deb"]);
  });
});
