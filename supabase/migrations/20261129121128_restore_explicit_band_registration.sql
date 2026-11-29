-- Applied to production as 20261129121128 (via the Supabase connector).
-- Recorded here verbatim; superseded in part by 20261129131125.
-- Restore explicit new band/solo registrations; claim-only/fan accounts stay auth-only.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $function$
declare
  v_type text := new.raw_user_meta_data->>'profile_type';
  v_name text := trim(new.raw_user_meta_data->>'band_name');
begin
  if v_type not in ('band','solo_artist') or v_type is null
     or v_name is null or v_name = '' then
    return new;
  end if;
  -- Serialize matching registrations and never attach an existing band's ownership.
  perform pg_advisory_xact_lock(hashtextextended(lower(v_name), 0));
  if exists (select 1 from public.profiles
             where user_id = new.id or lower(trim(band_name)) = lower(v_name)) then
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
