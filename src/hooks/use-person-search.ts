"use client";

import { searchPeople } from "@/lib/api/movies";
import type { Person } from "@/lib/types/database";
import { useCallback, useEffect, useRef, useState } from "react";

const DEBOUNCE_MS = 300;

/**
 * State for the cast/director pickers. Searches Movie IP + Music IP
 * (see searchPeople) after the user stops typing, and drops responses
 * that arrive after a newer search started.
 */
export function usePersonSearch() {
  const [personSearch, setPersonSearch] = useState("");
  const [personResults, setPersonResults] = useState<Person[]>([]);
  const [searchingPeople, setSearchingPeople] = useState(false);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const handlePersonSearch = useCallback((query: string) => {
    setPersonSearch(query);
    if (timer.current) clearTimeout(timer.current);
    const run = ++seq.current;
    if (query.trim().length < 2) {
      setPersonResults([]);
      setSearchingPeople(false);
      return;
    }
    setSearchingPeople(true);
    timer.current = setTimeout(async () => {
      try {
        const results = await searchPeople(query.trim());
        if (run === seq.current) setPersonResults(results);
      } catch {
        if (run === seq.current) setPersonResults([]);
      } finally {
        if (run === seq.current) setSearchingPeople(false);
      }
    }, DEBOUNCE_MS);
  }, []);

  /** Clear the box and results (and cancel any pending search). */
  const resetPersonSearch = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    seq.current++;
    setPersonSearch("");
    setPersonResults([]);
    setSearchingPeople(false);
  }, []);

  return { personSearch, personResults, searchingPeople, handlePersonSearch, resetPersonSearch };
}
