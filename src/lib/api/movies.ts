import { cachedQuery, notifyDataMutated } from "@/lib/api/cache";
import { addLinkedPerson, MusicLinkError, searchMusic } from "@/lib/api/music-people-client";
import { createClient } from "@/lib/supabase/client";
import { canBypassApproval } from "@/lib/types/database";
import type {
  MovieWithDetails,
  PlatformRight,
  MoviePeople,
  ExpiringRight,
  Person,
  GroupedMovie,
  MovieLanguageVersion,
} from "@/lib/types/database";
import { sanitizeError } from "@/lib/utils/sanitize-error";
import { orContains } from "@/lib/utils/search";

const supabase = createClient();
const MAX_LIMIT = 200;

export async function getMovies(options?: {
  source?: "home_production" | "acquired";
  search?: string;
  language?: string;
  certification?: string[];
  yearFrom?: number;
  yearTo?: number;
  limit?: number;
  offset?: number;
}): Promise<{ data: MovieWithDetails[]; count: number }> {
  // First try the view
  let query = supabase
    .from("movies_with_details")
    .select("*", { count: "exact" });

  if (options?.source) {
    query = query.eq("source", options.source);
  }

  if (options?.search) {
    query = query.or(orContains(options.search, ["title", "production_no"]));
  }

  if (options?.language) {
    query = query.eq("language", options.language);
  }

  if (options?.certification && options.certification.length > 0) {
    const certs = [...options.certification];
    if (certs.includes('UA') && !certs.includes('U/A')) {
      certs.push('U/A');
    }
    query = query.in("certification", certs);
  }

  if (options?.yearFrom) {
    query = query.gte("release_year", options.yearFrom);
  }

  if (options?.yearTo) {
    query = query.lte("release_year", options.yearTo);
  }

  query = query.order("title");

  const limit = Math.min(options?.limit || 50, MAX_LIMIT);
  query = query.limit(limit);

  if (options?.offset) {
    query = query.range(options.offset, options.offset + limit - 1);
  }

  const { data, error, count } = await query;

  // If view doesn't exist, fall back to direct query
  if (error && error.message.includes("does not exist")) {
    return getMoviesFromTable(options);
  }

  if (error) throw sanitizeError(error);

  return { data: data || [], count: count || 0 };
}

// Fallback function when view doesn't exist
async function getMoviesFromTable(options?: {
  source?: "home_production" | "acquired";
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{ data: MovieWithDetails[]; count: number }> {
  let query = supabase
    .from("movies")
    .select(`*`, { count: "exact" });

  if (options?.source) {
    query = query.eq("source", options.source);
  }

  if (options?.search) {
    query = query.or(orContains(options.search, ["title", "production_no"]));
  }

  query = query.order("title");

  if (options?.limit) {
    query = query.limit(options.limit);
  }

  if (options?.offset) {
    query = query.range(options.offset, options.offset + (options.limit || 10) - 1);
  }

  const { data, error, count } = await query;

  if (error) throw sanitizeError(error);

  // Transform data to match MovieWithDetails interface
  const moviesWithDetails: MovieWithDetails[] = await Promise.all(
    (data || []).map(async (movie: Record<string, unknown>) => {
      const { data: peopleData } = await supabase
        .from("movie_people")
        .select("role, billing_order, people(name:display_name)")
        .eq("movie_id", movie.id)
        .order("billing_order");

      const castNames = peopleData
        ?.filter((r: Record<string, unknown>) => r.role === "Actor")
        .map((r: Record<string, unknown>) => (r.people as { name: string } | null)?.name)
        .filter(Boolean).join(", ");
      const directorNames = peopleData
        ?.filter((r: Record<string, unknown>) => r.role === "Director")
        .map((r: Record<string, unknown>) => (r.people as { name: string } | null)?.name)
        .filter(Boolean).join(", ");

      return {
        ...movie,
        language: movie.language as string | null,
        production_house_name: movie.production_house_name as string | null,
        cast_names: castNames || undefined,
        director_names: directorNames || undefined,
      };
    })
  );

  return { data: moviesWithDetails, count: count || 0 };
}

export async function getMovieById(id: string): Promise<MovieWithDetails | null> {
  // Try view first
  const { data, error } = await supabase
    .from("movies_with_details")
    .select("*")
    .eq("id", id)
    .single();

  if (error && error.message.includes("does not exist")) {
    // Fall back to direct query
    return getMovieByIdFromTable(id);
  }

  if (error) throw sanitizeError(error);
  return data;
}

async function getMovieByIdFromTable(id: string): Promise<MovieWithDetails | null> {
  const { data: movie, error } = await supabase
    .from("movies")
    .select(`*`)
    .eq("id", id)
    .single();

  if (error) throw sanitizeError(error);
  if (!movie) return null;

  const { data: peopleData } = await supabase
    .from("movie_people")
    .select("role, billing_order, people(name:display_name)")
    .eq("movie_id", id)
    .order("billing_order");

  const castNames = peopleData
    ?.filter((r: Record<string, unknown>) => r.role === "Actor")
    .map((r: Record<string, unknown>) => (r.people as { name: string } | null)?.name)
    .filter(Boolean).join(", ");
  const directorNames = peopleData
    ?.filter((r: Record<string, unknown>) => r.role === "Director")
    .map((r: Record<string, unknown>) => (r.people as { name: string } | null)?.name)
    .filter(Boolean).join(", ");

  return {
    ...movie,
    language_name: (movie as { language: string | null }).language,
    production_house_name: (movie as Record<string, unknown>).production_house_name as string,
    cast_names: castNames || undefined,
    director_names: directorNames || undefined,
  };
}

export async function getMovieRights(movieId: string): Promise<PlatformRight[]> {
  const { data, error } = await supabase
    .from("platform_rights")
    .select(`
      *,
      platforms(name, platform_type)
    `)
    .eq("movie_id", movieId)
    .or(`end_date.is.null,end_date.gte.${new Date().toISOString().split("T")[0]}`)
    .order("start_date", { ascending: false });

  if (error) throw sanitizeError(error);
  return data || [];
}

export async function getMovieExpiredRights(movieId: string): Promise<PlatformRight[]> {
  const { data, error } = await supabase
    .from("platform_rights")
    .select(`
      *,
      platforms(name, platform_type)
    `)
    .eq("movie_id", movieId)
    .not("end_date", "is", null)
    .lt("end_date", new Date().toISOString().split("T")[0])
    .order("end_date", { ascending: false });

  if (error) throw sanitizeError(error);
  return data || [];
}

export async function getBulkMoviePlatformRights(movieIds: string[]): Promise<Record<string, PlatformRight[]>> {
  if (movieIds.length === 0) return {};
  const { data, error } = await supabase
    .from("platform_rights")
    .select(`*, platforms(name, platform_type)`)
    .in("movie_id", movieIds)
    .order("start_date", { ascending: true });
  if (error) throw sanitizeError(error);
  const map: Record<string, PlatformRight[]> = {};
  for (const r of data || []) {
    if (!map[r.movie_id]) map[r.movie_id] = [];
    map[r.movie_id].push(r);
  }
  return map;
}

export async function getMovieCast(movieId: string): Promise<MoviePeople[]> {
  const { data, error } = await supabase
    .from("movie_people")
    .select(`*, person:people(id, name:display_name, role)`)
    .eq("movie_id", movieId)
    .eq("role", "Actor")
    .order("billing_order");

  if (error) throw sanitizeError(error);
  return data || [];
}

export async function getMovieDirectors(movieId: string): Promise<MoviePeople[]> {
  const { data, error } = await supabase
    .from("movie_people")
    .select(`*, person:people(id, name:display_name, role)`)
    .eq("movie_id", movieId)
    .eq("role", "Director");

  if (error) throw sanitizeError(error);
  return data || [];
}

export async function getExpiringRights(
  fromDate?: string,
  toDate?: string
): Promise<ExpiringRight[]> {
  const today = new Date();
  const startDate = fromDate || today.toISOString().split('T')[0];
  // If toDate is not provided, we assume "All time" and use a far-future date
  const endDate = toDate || '2099-12-31';

  // Try to fetch from platform_rights with date range
  const { data, error } = await supabase
    .from("platform_rights")
    .select(`
      *,
      movies(id, title, source),
      platforms(name, platform_type)
    `)
    .eq("is_current", true)
    .gte("end_date", startDate)
    .lte("end_date", endDate)
    .order("end_date");

  if (error) throw sanitizeError(error);

  return (data || []).map((right: Record<string, unknown>) => {
    const rightEndDate = new Date(right.end_date as string);
    const daysUntilExpiry = Math.ceil((rightEndDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    const movies = right.movies as { id?: string; title?: string; source?: string } | null;
    const platforms = right.platforms as { name?: string; platform_type?: string } | null;

    return {
      ...right,
      movie_id: movies?.id || (right.movie_id as string),
      movie_title: movies?.title || "Unknown",
      movie_source: (movies?.source as "home_production" | "acquired") || "home_production",
      platform_name: platforms?.name,
      rights_type_name: platforms?.platform_type,
      days_until_expiry: daysUntilExpiry,
    } as ExpiringRight;
  });
}

export async function createMovie(
  movie: Partial<MovieWithDetails>
): Promise<MovieWithDetails> {
  const { data: { user } } = await supabase.auth.getUser();

  // Fetch the creator's role to determine approval status
  let approvalStatus: "pending" | "approved" = "pending";
  if (user?.id) {
    const { data: profile } = await supabase.from("user_profiles").select("role").eq("id", user.id).single();
    // admin tier and legal apply changes directly. data_analyst is editor-shaped and
    // deliberately still goes through approval.
    if (canBypassApproval(profile?.role)) approvalStatus = "approved";
  }

  const { data, error } = await supabase
    .from("movies")
    .insert({
      ...movie,
      wtp_library: movie.wtp_library || "WTP",
      approval_status: approvalStatus,
      created_by: user?.id ?? null,
      recensor_flag: movie.certification === "A" ? true : (movie.recensor_flag ?? false),
    })
    .select()
    .single();

  if (error) throw sanitizeError(error);
  notifyDataMutated();
  return data;
}

export async function updateMovie(
  id: string,
  movie: Partial<MovieWithDetails>
): Promise<MovieWithDetails> {
  // Auto-set recensor_flag when certification explicitly changes to A
  const payload = { ...movie };
  if (payload.certification === "A" && payload.recensor_flag === undefined) {
    payload.recensor_flag = true;
  }

  const { data, error } = await supabase
    .from("movies")
    .update(payload)
    .eq("id", id)
    .select()
    .single();

  if (error) throw sanitizeError(error);
  notifyDataMutated();
  return data;
}

export async function deleteMovie(id: string): Promise<void> {
  const { error } = await supabase.from("movies").delete().eq("id", id);

  if (error) throw sanitizeError(error);
  notifyDataMutated();
}

// Lookup functions for movie form
export async function getLanguages(): Promise<string[]> {
  const { data, error } = await supabase
    .from("movies")
    .select("language")
    .not("language", "is", null);

  if (error) throw sanitizeError(error);

  const uniqueLanguages = Array.from(new Set((data as { language: string }[]).map(m => m.language)));
  return uniqueLanguages.sort();
}

// Re-exported from production-houses.ts for backward compatibility
export { getProductionHouses } from "@/lib/api/production-houses";

/**
 * Cast/director picker search. Movie IP people first, then Music IP people
 * (the shared people master) who aren't in Movie IP yet — flagged
 * `music_only`. Pass a picked person through ensureMoviePerson() before use.
 * If Music IP can't be reached, only Movie IP results come back.
 */
export async function searchPeople(search: string): Promise<Person[]> {
  const [local, music] = await Promise.all([
    supabase
      .from("people")
      .select("*")
      .or(orContains(search, ["display_name", "name"]))
      .order("display_name")
      .limit(20),
    searchMusic(search).catch(() => []),
  ]);

  if (local.error) throw sanitizeError(local.error);
  // Pickers show the display name (Music IP's name when linked)
  const localPeople: Person[] = (local.data || []).map((p: Person) => ({ ...p, name: p.display_name || p.name }));

  const linkedIds = new Set(localPeople.map((p) => p.music_person_id?.toLowerCase()).filter(Boolean));
  const localNames = new Set(localPeople.map((p) => p.name.trim().toLowerCase()));
  const musicOnly: Person[] = music
    .filter(
      (m) =>
        !m.linked_movie_people?.length &&
        !linkedIds.has(m.id.toLowerCase()) &&
        !localNames.has(m.name.trim().toLowerCase())
    )
    .map((m) => ({ id: m.id, name: m.name, music_person_id: m.id, music_only: true }));

  return [...localPeople, ...musicOnly];
}

/**
 * Turn a picker result into a Movie IP person. Music-only hits are added to
 * Movie IP (linked to their Music person) first; if Movie IP already has
 * someone with that name, that person is used instead.
 */
export async function ensureMoviePerson(person: Person, role: "actor" | "director"): Promise<Person> {
  if (!person.music_only) return person;
  try {
    const added = await addLinkedPerson(person.id, role);
    notifyDataMutated();
    return { ...added, role: added.role ?? undefined, name: added.display_name || added.name };
  } catch (err) {
    const existing = err instanceof MusicLinkError && err.status === 409
      ? (err.body.existing as Person | null | undefined)
      : null;
    if (existing) return { ...existing, name: existing.display_name || existing.name };
    throw err;
  }
}

export async function addMoviePerson(
  movieId: string,
  personId: string,
  role: "Actor" | "Director",
  billingOrder?: number
): Promise<MoviePeople> {
  const { data, error } = await supabase
    .from("movie_people")
    .upsert(
      { movie_id: movieId, person_id: personId, role, billing_order: billingOrder ?? null },
      { onConflict: "movie_id,person_id,role", ignoreDuplicates: false }
    )
    .select(`*, person:people(id, name:display_name, role)`)
    .single();

  if (error) throw sanitizeError(error);

  // Keep people.role tag in sync
  await syncPersonRole(personId);

  return data;
}

export async function removeMoviePerson(id: string, personId: string): Promise<void> {
  const { error } = await supabase.from("movie_people").delete().eq("id", id);
  if (error) throw sanitizeError(error);
  await syncPersonRole(personId);
}

async function syncPersonRole(personId: string): Promise<void> {
  const { data } = await supabase
    .from("movie_people")
    .select("role")
    .eq("person_id", personId);

  const roles = new Set((data || []).map((r: { role: string }) => r.role));
  let newRole: string | null = null;
  if (roles.has("Actor") && roles.has("Director")) newRole = "both";
  else if (roles.has("Director")) newRole = "director";
  else if (roles.has("Actor")) newRole = "actor";

  await supabase.from("people").update({ role: newRole }).eq("id", personId);
}

/**
 * Get movies grouped by production number
 * Each group contains all language versions of the same movie
 */
type GroupedMovieOptions = {
  source?: "home_production" | "acquired" | "expired" | "bangladeshi" | "sold";
  search?: string;
  language?: string[];
  certification?: string[];
  yearFrom?: number;
  yearTo?: number;
  natureOfRights?: string;
  sortBy?: 'title_asc' | 'title_desc' | 'created_at_desc' | 'release_date_asc' | 'release_date_desc';
  limit?: number;
  offset?: number;
  approvalStatus?: "pending" | "approved" | "rejected" | "all";
};

/**
 * Cached front door for the grouped-movie list.
 *
 * Returning to a list — pressing back out of a movie, or re-applying a filter
 * just cleared — would otherwise re-run the identical query. The key names every
 * option that changes the result, so a hit is always the same question.
 */
export async function getGroupedMovies(
  options?: GroupedMovieOptions
): Promise<{ data: GroupedMovie[]; count: number }> {
  return cachedQuery(`groupedMovies:${JSON.stringify(options ?? {})}`, () =>
    fetchGroupedMovies(options)
  );
}

async function fetchGroupedMovies(
  options?: GroupedMovieOptions
): Promise<{ data: GroupedMovie[]; count: number }> {
  if (options?.language && options.language.length === 0) {
    return { data: [], count: 0 };
  }
  let query = supabase
    .from("movies_with_details")
    .select("*", { count: "exact" });

  const now = new Date().toISOString().split('T')[0];

  if (options?.source === 'expired') {
    // EXPIRED: acquired movies with a past agreement_end_date
    query = query.eq("source", "acquired").lt("agreement_end_date", now);
  } else if (options?.source === 'home_production') {
    // HOME: all home_production movies, excluding sold (those live in the Expired bucket)
    query = query.eq("source", "home_production")
      .or(`home_sold.is.null,home_sold.eq.false`);
  } else if (options?.source === 'acquired') {
    // ACQUIRED: non-expired acquired movies (no end date, or end date >= today)
    query = query.eq("source", "acquired")
      .or(`agreement_end_date.is.null,agreement_end_date.gte.${now}`);
  } else if (options?.source === 'bangladeshi') {
    // BANGLADESHI: all movies flagged as bangladeshi — no agreement date filtering
    query = query.eq("is_bangladeshi", true);
  } else if (options?.source === 'sold') {
    // SOLD: home movies explicitly flagged home_sold, or (legacy) with "Sold" in jointly_exploitation_rights
    query = query.eq("source", "home_production")
      .or(`home_sold.eq.true,jointly_exploitation_rights.ilike.%Sold%`);
  } else {
    // ALL: all home (not sold) + acquired (not expired)
    query = query.or(
      `and(source.eq.home_production,or(home_sold.is.null,home_sold.eq.false)),` +
      `and(source.eq.acquired,or(agreement_end_date.is.null,agreement_end_date.gte.${now}))`
    );
  }

  // By default show only approved movies; pass approvalStatus="all" to see everything
  const approvalFilter = options?.approvalStatus || "approved";
  if (approvalFilter !== "all") {
    query = query.eq("approval_status", approvalFilter);
  }

  if (options?.search) {
    // Note: director_names and cast_names only exist on the movies_with_details view,
    // not the base movies table, so we only search title and production_no here.
    query = query.or(orContains(options.search, ["title", "production_no"]));
  }

  if (options?.language && options.language.length > 0) {
    query = query.in("language", options.language);
  }

  if (options?.certification && options.certification.length > 0) {
    const certs = [...options.certification];
    if (certs.includes('UA') && !certs.includes('U/A')) {
      certs.push('U/A');
    }
    query = query.in("certification", certs);
  }

  if (options?.yearFrom) {
    query = query.gte("release_year", options.yearFrom);
  }

  if (options?.yearTo) {
    query = query.lte("release_year", options.yearTo);
  }

  if (options?.natureOfRights && options.natureOfRights !== 'all') {
    const nature = options.natureOfRights;

    if (nature === 'Sold' || nature === 'Sold/Expired') {
      query = query.ilike("jointly_exploitation_rights", "%Sold%");
    } else if (nature === 'Jointly Owned') {
      query = query.eq("jointly_owned", true);
    }
    // 'Other' and specific-nature filters are no longer supported after column drop
  }

  // Initial database sort by title just in case
  query = query.order("title");

  const { data: allMovies, error } = await query;

  if (error) throw sanitizeError(error);

  // Group movies by production_no
  const groupsMap = new Map<string, GroupedMovie>();

  (allMovies || []).forEach((movie: MovieWithDetails) => {
    // Use production_no if available, otherwise use the movie ID as a unique key
    const groupKey = movie.production_no || `single_${movie.id}`;

    if (!groupsMap.has(groupKey)) {
      // Determine base title (remove language suffix in parentheses)
      const baseTitle = movie.title.replace(/\s*\([^)]*\)\s*$/, "").trim();

      // Create new group
      groupsMap.set(groupKey, {
        production_no: groupKey,
        title: baseTitle,
        source: movie.source,
        release_year: movie.release_year,
        trailer_link: movie.trailer_link,
        production_house_name: movie.production_house_name,
        cast_names: movie.cast_names,
        director_names: movie.director_names,
        certification: movie.certification,
        versions: [],
        total_versions: 0,
        total_rights: 0,
        expired_rights: 0,
        created_at: movie.created_at,
      });
    }

    const group = groupsMap.get(groupKey)!;

    // Determine if this is the primary version (usually the one without language suffix or first one)
    const isPrimary = !movie.title.includes("(") || group.versions.length === 0;

    const version: MovieLanguageVersion = {
      ...movie,
      is_primary: isPrimary,
    };

    group.versions.push(version);
    if (isPrimary) {
      group.primary_version = version;
      // Update group's created_at to the primary version's if it exists
      if (movie.created_at) {
        group.created_at = movie.created_at;
      }
    }
    group.total_versions = group.versions.length;
  });

  // The suffix strip above is for language versions sharing a production_no
  // ("X (Hindi)" under "X"). A lone title keeps its full name: "Amanat (Repeat)"
  // or "Mon (2010)" stripped to "Amanat" / "Mon" became indistinguishable from
  // the original and unfindable by its real title.
  groupsMap.forEach((group) => {
    if (group.versions.length === 1) group.title = group.versions[0].title;
  });

  // Calculate rights counts for each group
  const allMovieIds = (allMovies || []).map((m: MovieWithDetails) => m.id);

  if (allMovieIds.length > 0) {
    const [rightsRes, extraDetailsRes] = await Promise.all([
      supabase
        .from("platform_rights")
        .select("movie_id, end_date")
        .in("movie_id", allMovieIds),
      supabase
        .from("movies")
        .select("id, wtp_library")
        .in("id", allMovieIds)
    ]);

    const allRights = rightsRes.data;
    const extraDetails = extraDetailsRes.data;

    if (extraDetails) {
      const extraDetailsMap = new Map(extraDetails.map((d: any) => [d.id, d.wtp_library]));
      groupsMap.forEach(group => {
        group.versions.forEach(version => {
          version.wtp_library = extraDetailsMap.get(version.id) as string | undefined;
        });
        if (group.primary_version) {
          group.primary_version.wtp_library = extraDetailsMap.get(group.primary_version.id) as string | undefined;
        }
      });
    }

    if (allRights) {
      const movieRightsMap = new Map<string, { total: number; expired: number }>();

      allRights.forEach((right: any) => {
        const current = movieRightsMap.get(right.movie_id) || { total: 0, expired: 0 };
        const isExpired = right.end_date && new Date(right.end_date) < new Date();

        movieRightsMap.set(right.movie_id, {
          total: current.total + 1,
          expired: current.expired + (isExpired ? 1 : 0)
        });
      });

      groupsMap.forEach(group => {
        group.versions.forEach(version => {
          const counts = movieRightsMap.get(version.id);
          if (counts) {
            group.total_rights += counts.total;
            group.expired_rights += counts.expired;
          }
        });
      });
    }
  }

  // Dubbed/language versions without their own poster fall back to the primary version's poster
  groupsMap.forEach(group => {
    const parentPoster = group.primary_version?.poster_url;
    if (parentPoster) {
      group.versions.forEach(version => {
        if (!version.poster_url) version.poster_url = parentPoster;
      });
    }
  });

  // Convert map to array and apply sorting
  let groupedArray = Array.from(groupsMap.values());

  const sortBy = options?.sortBy || 'title_asc';

  if (sortBy === 'title_asc') {
    groupedArray.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sortBy === 'title_desc') {
    groupedArray.sort((a, b) => b.title.localeCompare(a.title));
  } else if (sortBy === 'release_date_desc') {
    groupedArray.sort((a, b) => {
      const dateA = a.primary_version?.release_date ? new Date(a.primary_version.release_date).getTime() : (a.release_year ? new Date(`${a.release_year}-01-01`).getTime() : 0);
      const dateB = b.primary_version?.release_date ? new Date(b.primary_version.release_date).getTime() : (b.release_year ? new Date(`${b.release_year}-01-01`).getTime() : 0);
      return dateB - dateA;
    });
  } else if (sortBy === 'release_date_asc') {
    groupedArray.sort((a, b) => {
      const dateA = a.primary_version?.release_date ? new Date(a.primary_version.release_date).getTime() : (a.release_year ? new Date(`${a.release_year}-01-01`).getTime() : 9999999999999);
      const dateB = b.primary_version?.release_date ? new Date(b.primary_version.release_date).getTime() : (b.release_year ? new Date(`${b.release_year}-01-01`).getTime() : 9999999999999);
      return dateA - dateB;
    });
  } else if (sortBy === 'created_at_desc') {
    groupedArray.sort((a, b) => {
      const dateA = a.created_at ? new Date(a.created_at).getTime() : 0;
      const dateB = b.created_at ? new Date(b.created_at).getTime() : 0;
      return dateB - dateA;
    });
  }

  const totalGroups = groupedArray.length;

  // Apply pagination to groups
  if (options?.limit || options?.offset) {
    const start = options?.offset || 0;
    const end = start + (options?.limit || 50);
    groupedArray = groupedArray.slice(start, end);
  }

  return { data: groupedArray, count: totalGroups };
}

/**
 * Get all language versions of a movie by production number
 */
export async function getMovieVersions(productionNo: string): Promise<MovieLanguageVersion[]> {
  const { data, error } = await supabase
    .from("movies_with_details")
    .select("*")
    .eq("production_no", productionNo)
    .order("title");

  if (error) throw sanitizeError(error);

  return (data || []).map((movie: MovieWithDetails, index: number): MovieLanguageVersion => ({
    ...movie,
    is_primary: index === 0, // First one is considered primary
  }));
}
