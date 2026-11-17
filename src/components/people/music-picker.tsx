"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createInMusic,
  searchMusic,
  type MusicSearchResult,
} from "@/lib/api/music-people-client";
import { Loader2, Plus, Search } from "lucide-react";
import { useCallback, useRef, useState } from "react";

type Chosen = { id: string; name: string };

type CreateState =
  | { step: "idle" }
  | { step: "creating" }
  | { step: "exists"; music: MusicSearchResult }
  | { step: "candidates"; candidates: MusicSearchResult[] };

/**
 * Search Music IP's people list, pick one, or add the typed name to Music.
 * Calls onChoose with the Music person the user settled on. Music is only
 * called when the user searches or creates.
 */
export function MusicPicker({
  chooseLabel = "Add",
  busy = false,
  onChoose,
}: {
  chooseLabel?: string;
  busy?: boolean;
  onChoose: (music: Chosen) => void | Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MusicSearchResult[]>([]);
  const [searchedFor, setSearchedFor] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [create, setCreate] = useState<CreateState>({ step: "idle" });
  const seq = useRef(0);

  const runSearch = useCallback(async (text: string) => {
    const q = text.trim();
    if (!q) return;
    const mine = ++seq.current;
    setSearching(true);
    setError(null);
    setCreate({ step: "idle" });
    try {
      const people = await searchMusic(q);
      if (mine !== seq.current) return;
      setResults(people);
      setSearchedFor(q);
    } catch (err) {
      if (mine === seq.current) setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      if (mine === seq.current) setSearching(false);
    }
  }, []);

  const runCreate = async (force: boolean) => {
    const name = query.trim();
    if (!name) return;
    setCreate({ step: "creating" });
    setError(null);
    try {
      const res = await createInMusic({ name, force });
      if (res.status === "created") {
        setCreate({ step: "idle" });
        await onChoose({ id: res.music.id, name: res.music.name });
      } else if (res.status === "exists") {
        setCreate({ step: "exists", music: res.music });
      } else {
        setCreate({ step: "candidates", candidates: res.candidates });
      }
    } catch (err) {
      setCreate({ step: "idle" });
      setError(err instanceof Error ? err.message : "Could not add to Music IP");
    }
  };

  const disabled = busy || searching || create.step === "creating";

  const row = (p: MusicSearchResult) => {
    const others = p.linked_movie_people ?? [];
    return (
      <li
        key={p.id}
        className="flex items-center justify-between gap-3 rounded-[10px] border border-(--svf-border) bg-(--bg-raise)/40 px-3 py-2"
      >
        <div className="min-w-0">
          <p className="text-sm font-semibold text-(--text) truncate">{p.name}</p>
          {p.aliases.length > 0 && (
            <p className="text-xs text-(--text-faint) truncate">Also known as {p.aliases.join(", ")}</p>
          )}
          {others.length > 0 && (
            <p className="text-xs text-(--text-faint) truncate">
              Already linked to {others.map((m) => m.name).join(", ")}
            </p>
          )}
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onChoose({ id: p.id, name: p.name })}
          className="h-8 shrink-0 border-(--svf-border) text-(--text) hover:bg-(--hover)"
        >
          {chooseLabel}
        </Button>
      </li>
    );
  };

  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
      >
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-(--text-faint)" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Music IP by name or alias…"
            className="pl-9 h-10"
            maxLength={100}
            autoFocus
          />
        </div>
        <Button type="submit" disabled={disabled || !query.trim()} className="h-10 bg-red-600 hover:bg-red-500 text-white border-0">
          {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : "Search"}
        </Button>
      </form>

      {error && <p className="text-sm text-(--st-expired)">{error}</p>}

      {create.step === "exists" ? (
        <div className="space-y-2">
          <p className="text-sm text-(--text)">Music IP already has this person:</p>
          <ul className="space-y-2">{row(create.music)}</ul>
        </div>
      ) : create.step === "candidates" ? (
        <div className="space-y-2">
          <p className="text-sm text-(--text)">
            Music IP has similar people. Use one of them if it is the same person:
          </p>
          <ul className="space-y-2 max-h-64 overflow-y-auto">{create.candidates.map(row)}</ul>
          <div className="flex items-center justify-between gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setCreate({ step: "idle" })} className="text-(--text-faint) hover:text-(--text)">
              Back
            </Button>
            <Button size="sm" disabled={disabled} onClick={() => runCreate(true)} className="bg-red-600 hover:bg-red-500 text-white border-0">
              Create “{query.trim()}” anyway
            </Button>
          </div>
        </div>
      ) : (
        searchedFor !== null && (
          <div className="space-y-2">
            {results.length === 0 ? (
              <p className="text-sm text-(--text-faint)">No one in Music IP matches “{searchedFor}”.</p>
            ) : (
              <ul className="space-y-2 max-h-72 overflow-y-auto">{results.map(row)}</ul>
            )}
            <button
              type="button"
              disabled={disabled || !query.trim()}
              onClick={() => runCreate(false)}
              className="flex items-center gap-1.5 text-sm text-(--text-faint) hover:text-(--text) disabled:opacity-50"
            >
              {create.step === "creating" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Not listed? Add “{query.trim()}” to Music IP
            </button>
          </div>
        )
      )}
    </div>
  );
}
