import { NextResponse } from "next/server";
import { requirePeopleEditor } from "@/lib/music-link";
import { musicAppOrigin, UUID_RE } from "@/lib/music-people";

export const dynamic = "force-dynamic";

/**
 * GET /api/music-people/open/<musicPersonId>
 * "Edit in Music IP": redirects to the person's page in the Music app, so
 * the Music address stays in server config. Makes no call to Music.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requirePeopleEditor();
  if ("error" in auth) return auth.error;

  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  try {
    return NextResponse.redirect(`${musicAppOrigin()}/people/${id.toLowerCase()}`);
  } catch {
    return NextResponse.json({ error: "Music IP is not configured on this server" }, { status: 503 });
  }
}
