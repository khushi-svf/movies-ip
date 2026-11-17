-- ============================================================
-- 40 — Link Movie IP people to Music IP's people_master
--
-- Music IP owns a person's name, aliases and social links. Movie IP keeps
-- its own people rows, credits (movie_people) and movie-specific data, and
-- stores a pointer to the Music person plus a cached copy of their name.
--
-- Only adds. Nothing in people or movie_people is deleted or rewritten;
-- people.id and movie_people.person_id are untouched.
--
--   people.music_person_id  people_master.id in Music IP. NOT unique —
--                           several Movie rows may point at one Music
--                           person (e.g. two spellings of the same actor).
--   people.music_name       Music's name, copied at link time and by the
--                           daily sync. Never typed in Movie IP.
--   people.music_synced_at  when music_name was last written from Music.
--   people.link_status      'linked' | 'needs_review' | 'unlinked'.
--                           needs_review = linked, but Music no longer
--                           returns that id (deleted or merged); the cached
--                           name is kept until an admin re-links.
--   people.display_name     generated: music_name when present, else name.
--                           Every screen that shows a person reads this.
--
--   music_people_sync_runs  one row per sync (cron or manual). The next
--                           run asks Music for changes since the last
--                           successful run's started_at.
--
-- Guard trigger: only roles that may edit people — the same rule as the
-- people_update RLS policy (admin, super_admin, editor, data_analyst,
-- legal; not viewer) — or the service role (the daily sync) may change the
-- link columns, and a linked person's local name cannot be edited — it is
-- managed in Music IP.
--
-- Views movies_with_details and people_with_stats are rebuilt so cast and
-- director names come from display_name. Same columns as before, plus the
-- new people columns on people_with_stats (it selects p.*).
--
-- Depends on: 02_people.sql, 07_movie_people.sql,
--             32_add_data_analyst_and_super_admin_roles.sql (is_editor_role),
--             phase2_05 (movies_with_details), phase2_12 (people_with_stats).
-- Safe to re-run.
-- ============================================================

BEGIN;

-- ── 1. Columns ───────────────────────────────────────────────
ALTER TABLE people
    ADD COLUMN IF NOT EXISTS music_person_id UUID,
    ADD COLUMN IF NOT EXISTS music_name      TEXT,
    ADD COLUMN IF NOT EXISTS music_synced_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS link_status     TEXT NOT NULL DEFAULT 'unlinked';

ALTER TABLE people
    ADD COLUMN IF NOT EXISTS display_name TEXT
    GENERATED ALWAYS AS (COALESCE(NULLIF(BTRIM(music_name), ''), name)) STORED;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_link_status_check') THEN
        ALTER TABLE people
            ADD CONSTRAINT people_link_status_check
            CHECK (link_status IN ('linked', 'needs_review', 'unlinked'));
    END IF;
    -- A Music id exactly when the row is linked or under review.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'people_link_status_matches_id') THEN
        ALTER TABLE people
            ADD CONSTRAINT people_link_status_matches_id
            CHECK ((music_person_id IS NULL) = (link_status = 'unlinked'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_people_music_person_id
    ON people (music_person_id) WHERE music_person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_people_link_status ON people (link_status);

COMMENT ON COLUMN people.music_person_id IS 'people_master.id in Music IP. Not unique: several Movie people may point at one Music person.';
COMMENT ON COLUMN people.music_name      IS 'Cached name from Music IP (link time + daily sync). Shown instead of name when set.';
COMMENT ON COLUMN people.music_synced_at IS 'When music_name was last written from Music IP.';
COMMENT ON COLUMN people.link_status     IS 'linked | needs_review (Music no longer returns the id) | unlinked';
COMMENT ON COLUMN people.display_name    IS 'music_name when set, else name. Use this wherever a person''s name is shown.';

-- ── 2. Guard: who may change the link ────────────────────────
-- Same roles as the people_update policy (32_add_data_analyst_…).
CREATE OR REPLACE FUNCTION public.can_edit_people(user_id UUID)
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.is_editor_role(user_id) OR public.get_user_role(user_id) = 'legal';
$$;

CREATE OR REPLACE FUNCTION public.guard_people_music_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- No signed-in user: the service role (daily sync). Allowed.
    IF auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF (NEW.music_person_id IS NOT NULL OR NEW.music_name IS NOT NULL
            OR NEW.music_synced_at IS NOT NULL OR NEW.link_status <> 'unlinked')
           AND NOT public.can_edit_people(auth.uid()) THEN
            RAISE EXCEPTION 'You do not have permission to link people to Music IP'
                USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;

    IF (NEW.music_person_id, NEW.music_name, NEW.music_synced_at, NEW.link_status)
       IS DISTINCT FROM
       (OLD.music_person_id, OLD.music_name, OLD.music_synced_at, OLD.link_status)
       AND NOT public.can_edit_people(auth.uid()) THEN
        RAISE EXCEPTION 'You do not have permission to change a person''s Music IP link'
            USING ERRCODE = '42501';
    END IF;

    -- Linked before and after: the name belongs to Music IP.
    IF OLD.music_person_id IS NOT NULL AND NEW.music_person_id IS NOT NULL
       AND NEW.name IS DISTINCT FROM OLD.name THEN
        RAISE EXCEPTION 'This person is linked to Music IP. Edit the name in Music IP.'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_people_guard_music_link ON people;
CREATE TRIGGER trg_people_guard_music_link
    BEFORE INSERT OR UPDATE ON people
    FOR EACH ROW EXECUTE FUNCTION public.guard_people_music_link();

-- ── 3. Sync run log ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS music_people_sync_runs (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trigger       TEXT NOT NULL DEFAULT 'cron' CHECK (trigger IN ('cron', 'manual')),
    status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed')),
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    updated_since TIMESTAMPTZ,          -- watermark sent to Music (NULL = first run)
    changed_seen  INTEGER NOT NULL DEFAULT 0,  -- Music people returned by ?updated_since
    renamed       INTEGER NOT NULL DEFAULT 0,  -- Movie rows whose music_name changed
    relinked      INTEGER NOT NULL DEFAULT 0,  -- Movie rows moved to a merge survivor
    missing       INTEGER NOT NULL DEFAULT 0,  -- Movie rows set to needs_review
    restored      INTEGER NOT NULL DEFAULT 0,  -- needs_review rows Music returns again
    error         TEXT
);

CREATE INDEX IF NOT EXISTS idx_music_people_sync_runs_started
    ON music_people_sync_runs (started_at DESC);

ALTER TABLE music_people_sync_runs ENABLE ROW LEVEL SECURITY;

-- Anyone who can edit people can read the log. Only the service role
-- writes it (no write policies).
DROP POLICY IF EXISTS "music_people_sync_runs_select" ON music_people_sync_runs;
CREATE POLICY "music_people_sync_runs_select" ON music_people_sync_runs
    FOR SELECT TO authenticated
    USING (public.can_edit_people(auth.uid()));

-- ── 4. Views: names from display_name ────────────────────────
-- DROP without CASCADE: if anything else depends on these views, stop here
-- rather than silently dropping it.
DROP VIEW IF EXISTS movies_with_details;
CREATE VIEW movies_with_details AS
SELECT
    m.*,
    (
        SELECT STRING_AGG(p.display_name, ', ' ORDER BY mp.billing_order NULLS LAST, p.display_name)
        FROM movie_people mp
        JOIN people p ON p.id = mp.person_id
        WHERE mp.movie_id = m.id AND mp.role = 'Actor'
    ) AS cast_names,
    (
        SELECT STRING_AGG(p.display_name, ', ' ORDER BY p.display_name)
        FROM movie_people mp
        JOIN people p ON p.id = mp.person_id
        WHERE mp.movie_id = m.id AND mp.role = 'Director'
    ) AS director_names
FROM movies m;

-- Same as phase2_12, rebuilt so p.* picks up the new columns.
DROP VIEW IF EXISTS people_with_stats;
CREATE VIEW people_with_stats AS
WITH credits AS (
    SELECT
        mp.person_id,
        mp.role,
        TRIM(REGEXP_REPLACE(m.title, '\s*\([^)]*\)', '', 'g')) AS base_title
    FROM movie_people mp
    JOIN movies m ON m.id = mp.movie_id
    WHERE m.title IS NOT NULL AND TRIM(m.title) <> ''
)
SELECT
    p.*,
    COUNT(DISTINCT c.base_title)                                        AS movies_count,
    COUNT(DISTINCT c.base_title) FILTER (WHERE c.role = 'Actor')        AS movies_as_actor,
    COUNT(DISTINCT c.base_title) FILTER (WHERE c.role = 'Director')     AS movies_as_director,
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT c.base_title), NULL)                AS movies_list
FROM people p
LEFT JOIN credits c ON c.person_id = p.id
GROUP BY p.id;

COMMIT;
