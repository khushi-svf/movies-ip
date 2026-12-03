"use client";

import { Button } from "@/components/ui/button";
import { useAppToast } from "@/hooks/use-app-toast";
import { addLinkedPerson, MusicLinkError, searchMusic, type MusicSearchResult } from "@/lib/api/music-people-client";
import { Loader2, Music2, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const DEBOUNCE_MS = 400;

/**
 * People page search: Music IP people who match the search but aren't in
 * Movie IP yet. Each can be added here, or straight from a movie's cast /
 * director picker (which adds them to Movie IP automatically).
 * Only for roles that can edit people (the Music search route needs it).
 */
export function MusicIpMatches({
  query,
  movieMusicIds,
  movieNames,
  onAdded,
}: {
  query: string;
  /** music_person_id of every Movie IP person already loaded. */
  movieMusicIds: Set<string>;
  /** Lower-cased names of every Movie IP person already loaded. */
  movieNames: Set<string>;
  onAdded: () => void;
}) {
  const toast = useAppToast();
  const [results, setResults] = useState<MusicSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const seq = useRef(0);

  const q = query.replace(/\s+/g, " ").trim();

  useEffect(() => {
    const run = ++seq.current;
    if (q.length < 2) { setResults([]); setLoading(false); return; }
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const people = await searchMusic(q);
        if (run === seq.current) setResults(people);
      } catch {
        if (run === seq.current) setResults([]);
      } finally {
        if (run === seq.current) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q]);

  const notInMovie = results.filter(
    (m) =>
      !m.linked_movie_people?.length &&
      !movieMusicIds.has(m.id.toLowerCase()) &&
      !movieNames.has(m.name.trim().toLowerCase())
  );

  const add = async (m: MusicSearchResult) => {
    setAddingId(m.id);
    try {
      await addLinkedPerson(m.id);
      toast.success(`${m.name} added to Movie IP, linked to Music IP`);
      setResults((prev) => prev.filter((r) => r.id !== m.id));
      onAdded();
    } catch (err) {
      const existing = err instanceof MusicLinkError ? (err.body.existing as { name: string } | null) : null;
      toast.error(existing ? `Movie IP already has "${existing.name}"` : err instanceof Error ? err.message : "Could not add person");
    } finally {
      setAddingId(null);
    }
  };

  if (q.length < 2) return null;
  if (loading && notInMovie.length === 0) {
    return (
      <div className="flex items-center gap-2 text-xs text-(--text-faint)">
        <Loader2 className="h-3 w-3 animate-spin" /> Checking Music IP…
      </div>
    );
  }
  if (notInMovie.length === 0) return null;

  return (
    <section className="rounded-[14px] border border-(--svf-border) bg-(--panel) p-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-lg bg-violet-500/15 border border-violet-500/30">
          <Music2 className="h-4 w-4 text-violet-400" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-(--text)">Found in Music IP</h3>
          <p className="text-xs text-(--text-faint) mt-0.5">
            Not in Movie IP yet. You can add them as cast or director straight from a movie&apos;s page —
            they&apos;re added to Movie IP automatically — or add them here.
          </p>
        </div>
      </div>
      <div className="divide-y divide-(--svf-border) border border-(--svf-border) rounded-[10px] bg-(--bg-raise)">
        {notInMovie.map((m) => (
          <div key={m.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <div className="min-w-0">
              <div className="text-sm font-medium text-(--text) truncate">{m.name}</div>
              {m.aliases?.length > 0 && (
                <div className="text-xs text-(--text-faint) truncate">Also known as {m.aliases.join(", ")}</div>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="h-8 shrink-0 gap-1.5 border-(--svf-border) text-(--text) hover:bg-(--hover)"
              disabled={addingId !== null}
              onClick={() => add(m)}
            >
              {addingId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Add to Movie IP
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
