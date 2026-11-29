-- ============================================================================
-- Regression: band / solo registration (handle_new_user) + owner follow-up.
-- SELF-ROLLING-BACK: inserts throwaway auth users (emails @invalid.test) and
-- raises its results as an exception, so nothing persists and no mail is
-- sent. Requires 20261129131125. Expect FAILURES=0.
-- Last run: production 2026-11-29 after 20261129131125, 25/25 pass.
-- Assumes production listings "KOLUMBIA" and "Red Light Spies" exist (R07-R10,
-- R19-R23); adapt those names for other databases.
-- ============================================================================

create function pg_temp.as_role(p_role text, p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; n bigint;
begin
  perform set_config('request.jwt.claims', case when p_uid is null then json_build_object('role', p_role)::text else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  execute p_sql into v;
  get diagnostics n = row_count;
  perform set_config('role', 'none', true);
  return 'OK rows=' || n || coalesce(' val=' || v, '');
exception when others then
  perform set_config('role', 'none', true);
  return 'ERR ' || sqlstate;
end $f$;

create function pg_temp.chk(p_label text, p_got text, p_like text, inout r text, inout fails int) language plpgsql as $f$
begin
  r := r || rpad(p_label, 52) || ': ' || coalesce(p_got,'<null>') || case when coalesce(p_got,'') like p_like then '' else '   <-- FAIL (want ' || p_like || ')' end || E'\n';
  if coalesce(p_got,'') not like p_like then fails := fails + 1; end if;
end $f$;

do $t$
declare
  uN uuid := gen_random_uuid(); uN2 uuid := gen_random_uuid(); uS uuid := gen_random_uuid();
  uK1 uuid := gen_random_uuid(); uK2 uuid := gen_random_uuid(); uR uuid := gen_random_uuid();
  uF uuid := gen_random_uuid(); uP uuid := gen_random_uuid(); uC uuid := gen_random_uuid(); uL uuid := gen_random_uuid();
  pN uuid; r text := E'\n'; fails int := 0; n_before bigint; rls_owner_before uuid; kol_owner_before uuid;
begin
  select count(*) into n_before from public.profiles;
  select user_id into rls_owner_before from public.profiles where band_name = 'Red Light Spies';
  select user_id into kol_owner_before from public.profiles where band_name = 'KOLUMBIA';
  insert into auth.users (id, aud, role, email, raw_user_meta_data) values
   (uN,  'authenticated','authenticated','rr-new@invalid.test',  '{"profile_type":"band","band_name":"  Rr Test   Newband "}'),
   (uN2, 'authenticated','authenticated','rr-new2@invalid.test', '{"profile_type":"band","band_name":"rr test newband"}'),
   (uS,  'authenticated','authenticated','rr-solo@invalid.test', '{"profile_type":"solo_artist","band_name":"Rr Test Soloist"}'),
   (uK1, 'authenticated','authenticated','rr-k1@invalid.test',   '{"profile_type":"band","band_name":"kolumbia"}'),
   (uK2, 'authenticated','authenticated','rr-k2@invalid.test',   '{"profile_type":"solo_artist","band_name":"  KOLUMBIA  "}'),
   (uR,  'authenticated','authenticated','rr-r@invalid.test',    '{"profile_type":"band","band_name":"Red  Light   Spies"}'),
   (uF,  'authenticated','authenticated','rr-f@invalid.test',    '{"profile_type":"fan","display_name":"A Fan"}'),
   (uP,  'authenticated','authenticated','rr-p@invalid.test',    '{"profile_type":"promoter","band_name":"Rr Promoter"}'),
   (uC,  'authenticated','authenticated','rr-c@invalid.test',    '{"profile_type":"band","band_name":"   "}'),
   (uL,  'authenticated','authenticated','rr-l@invalid.test',    jsonb_build_object('profile_type','band','band_name', repeat('x', 121)));
  select id into pN from public.profiles where user_id = uN;

  select c.r, c.fails into r, fails from pg_temp.chk('R01 new band: profile created', (select count(*)::text from public.profiles where user_id=uN), '1', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R02 new band: name whitespace normalised', (select band_name from public.profiles where user_id=uN), 'Rr Test Newband', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R03 new band: owner/claimed/role/flags', (select concat_ws('|', role, claimed::text, claim_status, admin_created::text, verified::text, disabled::text, band_status, profile_type) from public.profiles where user_id=uN), 'band|true|claimed|false|false|false|active|band', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R04 new band: slug has no -2 suffix', (select band_slug from public.profiles where user_id=uN), 'rr-test-newband', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R05 same name again: no second profile', (select count(*)::text from public.profiles where user_id=uN2), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R06 new solo artist: profile created', (select profile_type from public.profiles where user_id=uS), 'solo_artist', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R07 existing band (case): no profile', (select count(*)::text from public.profiles where user_id=uK1), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R08 existing band (spaces, other type): none', (select count(*)::text from public.profiles where user_id=uK2), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R09 existing band (inner spaces): no profile', (select count(*)::text from public.profiles where user_id=uR), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R10 existing owners unchanged', ((select user_id from public.profiles where band_name='Red Light Spies') = rls_owner_before and (select user_id from public.profiles where band_name='KOLUMBIA') = kol_owner_before)::text, 'true', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R11 fan: auth-only', (select count(*)::text from public.profiles where user_id=uF), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R12 promoter: auth-only', (select count(*)::text from public.profiles where user_id=uP), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R13 claim-only/blank name: auth-only', (select count(*)::text from public.profiles where user_id=uC), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R14 over-long name: auth-only', (select count(*)::text from public.profiles where user_id=uL), '0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R15 only 2 new profiles in total', ((select count(*) from public.profiles) - n_before)::text, '2', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R16 owner reads own new profile', pg_temp.as_role('authenticated', uN, format('select id::text from public.profiles where user_id=%L', uN)), 'OK rows=1 val=' || pN, r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R17 owner saves details by id', pg_temp.as_role('authenticated', uN, format('update public.profiles set city=''Brighton'', genre=''Indie Rock'', phone=''0700'' where id=%L returning band_slug', pN)), 'OK rows=1 val=rr-test-newband', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R18 owner cannot self-verify / promote', pg_temp.as_role('authenticated', uN, format('update public.profiles set verified=true, role=''admin'' where id=%L returning id', pN)), 'ERR 42501', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R19 claim-only acct cannot read KOLUMBIA row', pg_temp.as_role('authenticated', uK1, 'select phone from public.profiles where band_name=''KOLUMBIA'''), 'OK rows=0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R20 claim-only acct cannot edit KOLUMBIA', pg_temp.as_role('authenticated', uK1, 'update public.profiles set bio=''x'' where band_name=''KOLUMBIA'' returning id'), 'OK rows=0', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R21 new band public, private fields hidden', pg_temp.as_role('anon', null, format('select coalesce(booking_email,''hidden'') from public.public_profiles where id=%L', pN)), 'OK rows=1 val=hidden', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R22 existing-name check sees KOLUMBIA (search)', pg_temp.as_role('anon', null, 'select string_agg(name, '','') from public.search_entities(''band'',''kolumbia'',8)'), '%KOLUMBIA%', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R23 existing-name check sees Red Light Spies', pg_temp.as_role('anon', null, 'select string_agg(name, '','') from public.search_entities(''band'',''Red Light Spies'',8)'), '%Red Light Spies%', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R24 earlier fix: anon base profiles blocked', pg_temp.as_role('anon', null, 'select count(*)::text from public.profiles'), 'ERR 42501', r, fails) c;
  select c.r, c.fails into r, fails from pg_temp.chk('R25 earlier fix: anon newsletter opt-in blocked', pg_temp.as_role('anon', null, 'select public.record_newsletter_opt_in(''x@invalid.test'',''website_signup'',null)::text'), 'ERR 42501', r, fails) c;

  r := r || E'\nFAILURES=' || fails;
  raise exception 'REGISTRATION_TRIGGER (rolled back): %', r;
end
$t$;
