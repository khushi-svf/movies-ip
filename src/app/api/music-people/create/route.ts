import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, requirePeopleEditor } from "@/lib/music-link";
import { createMusicPerson, type MusicPerson } from "@/lib/music-people";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  aliases: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  force: z.boolean().optional(),
});

const out = (p: MusicPerson) => ({ id: p.id, name: p.name, aliases: p.aliases });

/**
 * POST /api/music-people/create { name, aliases?, force? }
 *
 *   201 { status: "created", music }            added to Music; the client then calls /add-person
 *   200 { status: "exists", music }             Music already has this exact name;
 *                                               the user confirms, then /add-person
 *   409 { status: "candidates", candidates }    similar people exist — pick one (/add-person) or resend with force
 */
export async function POST(request: Request) {
  const auth = await requirePeopleEditor();
  if ("error" in auth) return auth.error;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const { name, aliases, force } = parsed.data;

  try {
    const res = await createMusicPerson({
      name,
      aliases,
      force,
      sourceRef: "movie-ip:add-person",
    });

    if (res.status === "candidates") {
      return NextResponse.json({ status: "candidates", candidates: res.candidates.map(out) }, { status: 409 });
    }
    if (res.status === "exists") {
      return NextResponse.json({ status: "exists", music: out(res.person) });
    }

    return NextResponse.json({ status: "created", music: out(res.person) }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "music-people/create");
  }
}
