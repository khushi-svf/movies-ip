-- ============================================================
-- 41: Music IP link — every role except viewer
-- ============================================================
-- Production was set up from an early draft of 40_people_music_link.sql
-- that made linking people to Music IP admin-only ("Only administrators
-- can link people to Music IP"). This brings the live DB in line with the
-- final sql/40: adding/linking people is allowed for the same roles as the
-- people_update policy — admin, super_admin, data_analyst, editor, legal.
-- Viewer stays blocked.
--
-- Needed by: "Add New Person" on the People page and the cast/director
-- pickers on New Movie / Edit Movie, which add Music IP people to Movie IP.
--
-- Safe to re-run.

BEGIN;

-- 1. Who may add/edit people (same rule as people_update RLS)
CREATE OR REPLACE FUNCTION public.can_edit_people(user_id UUID)
RETURNS BOOLEAN LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT public.is_editor_role(user_id) OR public.get_user_role(user_id) = 'legal';
$$;

-- 2. Link guard: was is_admin_role, now can_edit_people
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

-- The trigger itself already exists and points at this function; recreate
-- it anyway so a fresh DB ends up the same.
DROP TRIGGER IF EXISTS trg_people_guard_music_link ON people;
CREATE TRIGGER trg_people_guard_music_link
    BEFORE INSERT OR UPDATE ON people
    FOR EACH ROW EXECUTE FUNCTION public.guard_people_music_link();

-- 3. Sync log readable by the same roles (was admin-only)
DROP POLICY IF EXISTS "music_people_sync_runs_select" ON music_people_sync_runs;
CREATE POLICY "music_people_sync_runs_select" ON music_people_sync_runs
    FOR SELECT TO authenticated
    USING (public.can_edit_people(auth.uid()));

COMMIT;

-- ── Check (expect: true, true, can_edit_people(auth.uid())) ──
-- SELECT
--   pg_get_functiondef('public.guard_people_music_link'::regproc) LIKE '%can_edit_people%' AS trigger_fixed,
--   EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'can_edit_people')                   AS has_can_edit_people,
--   (SELECT pg_get_expr(polqual, polrelid) FROM pg_policy
--     WHERE polname = 'music_people_sync_runs_select')                                  AS sync_policy;
