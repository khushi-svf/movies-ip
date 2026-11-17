import { NextResponse } from "next/server";
import { errorResponse, requirePeopleEditor } from "@/lib/music-link";
import { searchMusicPeople } from "@/lib/music-people";

export const dynamic = "force-dynamic";

/**
 * GET /api/music-people/search?q=<text>
 * Proxy (people editors only) to Music IP's people search (name + aliases).
 * Each Music person comes back with the Movie people already linked to it.
 */
export async function GET(request: Request) {
  const auth = await requirePeopleEditor();
  if ("error" in auth) return auth.error;

  const q = new URL(request.url).searchParams.get("q")?.replace(/\s+/g, " ").trim() ?? "";
  if (!q) return NextResponse.json({ people: [] });
  if (q.length > 100) return NextResponse.json({ error: "Search must be 100 characters or fewer" }, { status: 400 });

  try {
    const people = await searchMusicPeople(q, 20);
    const ids = people.map((p) => p.id.toLowerCase());
    const linked = new Map<string, { id: string; name: string }[]>();
    if (ids.length) {
      const { data } = await auth.supabase
        .from("people")
        .select("id, name, music_person_id")
        .in("music_person_id", ids);
      for (const r of data ?? []) {
        const key = (r.music_person_id as string).toLowerCase();
        linked.set(key, [...(linked.get(key) ?? []), { id: r.id, name: r.name }]);
      }
    }
    return NextResponse.json({
      people: people.map((p) => ({
        id: p.id,
        name: p.name,
        aliases: p.aliases,
        instagram_url: p.instagram_url,
        facebook_url: p.facebook_url,
        linked_movie_people: linked.get(p.id.toLowerCase()) ?? [],
      })),
    });
  } catch (err) {
    return errorResponse(err, "music-people/search");
  }
}
