import { NextResponse } from "next/server";
import { z } from "zod";
import { dbErrorMessage, errorResponse, linkValues, PERSON_LINK_COLUMNS, requirePeopleEditor } from "@/lib/music-link";
import { getMusicPerson, UUID_RE } from "@/lib/music-people";

export const dynamic = "force-dynamic";

const schema = z.object({
  musicPersonId: z.string().regex(UUID_RE, "Invalid Music person id"),
  role: z.enum(["actor", "director", "both"]).optional(),
});

/**
 * POST /api/music-people/add-person { musicPersonId, role? }
 * Adds a Movie IP person already linked to a Music person (the "Add person"
 * flow, after the user picked or created someone in Music). The local name
 * is the Music name.
 *
 * 409 { existing } when Movie IP already has a person with that name, so
 * the user can open and link that one instead of making a duplicate.
 */
export async function POST(request: Request) {
  const auth = await requirePeopleEditor();
  if ("error" in auth) return auth.error;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  try {
    const mp = await getMusicPerson(parsed.data.musicPersonId);
    if (!mp) return NextResponse.json({ error: "That person was not found in Music IP" }, { status: 404 });
    if (mp.merged_into) {
      return NextResponse.json({ error: "That Music person was merged into another one — search again" }, { status: 409 });
    }

    const { data, error } = await auth.supabase
      .from("people")
      .insert({ name: mp.name, role: parsed.data.role ?? null, ...linkValues(mp) })
      .select(PERSON_LINK_COLUMNS)
      .single();

    if (error?.code === "23505") {
      // people has a case-insensitive unique name
      const { data: existing } = await auth.supabase
        .from("people")
        .select(PERSON_LINK_COLUMNS)
        .ilike("name", mp.name.replace(/[\\%_]/g, "\\$&"))
        .maybeSingle();
      return NextResponse.json(
        { error: `Movie IP already has a person named "${mp.name}"`, existing },
        { status: 409 }
      );
    }
    if (error) return NextResponse.json({ error: dbErrorMessage(error) }, { status: 400 });
    return NextResponse.json({ person: data }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "music-people/add-person");
  }
}
