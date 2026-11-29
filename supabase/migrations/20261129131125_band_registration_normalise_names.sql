-- Applied to production as 20261129131125.
-- Follow-up to 20261129121128 restore_explicit_band_registration.
-- Name matching now collapses internal whitespace (matching the frontend's
-- normalizeEntityName), so "Red  Light Spies" can no longer create a
-- near-duplicate of "Red Light Spies". Stored names are whitespace-
-- normalised; names over 120 characters stay auth-only. Otherwise unchanged:
-- only explicit band/solo_artist registrations with a new name create a
-- claimed, owner-linked profile; everything else stays auth-only.
-- Verified by supabase/tests/band_registration_trigger_regression.sql (25/25 live).
set lock_timeout = '3s';
create or replace function public.handle_new_user()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_type text := new.raw_user_meta_data->>'profile_type';
  v_name text := regexp_replace(trim(coalesce(new.raw_user_meta_data->>'band_name', '')), '\s+', ' ', 'g');
  v_key  text := lower(v_name);
begin
  -- Only an explicit band / solo_artist registration with a usable name
  -- creates a profile. Fans, venues, festivals, promoters and claim-only
  -- accounts stay auth-only.
  if v_type is null or v_type not in ('band', 'solo_artist')
     or v_name = '' or length(v_name) > 120 then
    return new;
  end if;
  -- Serialise registrations of the same (normalised) name, and never create
  -- a second listing for a name that already exists in any form: existing
  -- artists go through the reviewed claim flow instead.
  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  if exists (select 1 from public.profiles
             where user_id = new.id
                or regexp_replace(lower(trim(band_name)), '\s+', ' ', 'g') = v_key) then
    return new;
  end if;
  insert into public.profiles
    (user_id, band_name, profile_type, role, band_slug, band_status,
     claimed, claim_status, claimed_at, admin_created, verified)
  values
    (new.id, v_name, v_type, 'band', public.generate_band_slug(v_name), 'active',
     true, 'claimed', now(), false, false);
  return new;
end;
$function$;
