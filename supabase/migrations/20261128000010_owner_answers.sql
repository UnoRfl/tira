-- Owner answers (2026-11-28): name + phone required, club address/hours shown on the site,
-- game reminders and refund-deadline reminders by email. Re-runnable (demo runs it on every open).
-- Settings (fee, lengths, peak, hours) are DATA, set per club: see src/db/demo-club.sql for the demo
-- and the live update in the same commit's notes. This file only holds functions.

-- ── club_info: + hours, address, map link, phone ──
create or replace function public.club_info(p_club uuid default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', cl.id, 'name', cl.name, 'timezone', cl.timezone, 'currency', cl.currency,
    'price_per_hour_cents', cfg->'price_per_hour_cents', 'slot_minutes', cfg->'slot_minutes',
    'granularity', cfg->'start_granularity_min', 'public_window_days', cfg->'public_window_days',
    'member_window_days', cfg->'member_window_days', 'otp_channel', cfg->'otp_channel',
    'cancel_cutoff_min', cfg->'cancel_cutoff_min',
    'address', coalesce(cfg->>'address', ''), 'maps_url', coalesce(cfg->>'maps_url', ''), 'phone', coalesce(cfg->>'phone', ''),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', weekday, 'opens', to_char(opens, 'HH24:MI'),
                'closes', to_char(closes, 'HH24:MI')) order by weekday), '[]')
              from public.opening_hours where club_id = cl.id),
    'dp', jsonb_build_object(
      'enabled', coalesce((cfg->>'dp_enabled')::boolean, false), 'per_hour_cents', cfg->'dp_per_hour_cents',
      'for_all', cfg->'dp_for_all', 'for_prime', cfg->'dp_for_prime', 'min_minutes', cfg->'dp_min_minutes',
      'for_strikes', cfg->'dp_for_strikes', 'pay_min', cfg->'dp_pay_min', 'refund_min', cfg->'dp_refund_min',
      'gcash_name', case when (cfg->>'dp_enabled')::boolean then cfg->'dp_gcash_name' else '""'::jsonb end,
      'gcash_number', case when (cfg->>'dp_enabled')::boolean then cfg->'dp_gcash_number' else '""'::jsonb end,
      'qr', case when (cfg->>'dp_enabled')::boolean then cfg->'dp_qr' else '""'::jsonb end),
    'courts', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort, name), '[]')
               from public.courts where club_id = cl.id and active))
  from public.clubs cl, lateral (select public._cfg(cl.id) as cfg) x
  where p_club is null or cl.id = p_club
  order by cl.name limit 1
$$;

-- ── PH mobile number → 09XXXXXXXXX, or null when it isn't one ──
create or replace function public._ph_mobile(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case
    when d ~ '^09\d{9}$' then d
    when d ~ '^639\d{9}$' then '0' || substr(d, 3)
    when d ~ '^9\d{9}$' then '0' || d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

-- ── ensure_profile: name and a PH mobile number are required (unless already on file) ──
create or replace function public.ensure_profile(p_club uuid, p_name text, p_phone text default null, p_consent boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); em text := lower(auth.jwt()->>'email'); cid uuid; consent timestamptz;
        nm text := nullif(trim(p_name), ''); ph text := public._ph_mobile(p_phone); cur public.contacts;
begin
  if uid is null or em is null then raise exception 'sign_in_required'; end if;
  if nullif(trim(coalesce(p_phone, '')), '') is not null and ph is null then raise exception 'phone_bad'; end if;
  select contact_id into cid from public.profiles where id = uid;
  if cid is null then
    select id into cid from public.contacts where club_id = p_club and lower(email) = em;
  end if;
  if cid is not null then select * into cur from public.contacts where id = cid; end if;
  if coalesce(nm, nullif(cur.name, '')) is null then raise exception 'name_required'; end if;
  if coalesce(ph, cur.phone) is null then raise exception 'phone_required'; end if;
  if cur.consent_at is null and not p_consent then raise exception 'consent_required'; end if;

  if cid is null then
    insert into public.contacts (club_id, name, email, phone, verified_at, consent_at)
    values (p_club, nm, em, ph, now(), now()) returning id into cid;
  else
    update public.contacts set verified_at = coalesce(verified_at, now()), consent_at = coalesce(consent_at, now()),
           name = coalesce(nm, name), phone = coalesce(ph, phone)
    where id = cid;
  end if;
  insert into public.profiles (id, contact_id) values (uid, cid) on conflict (id) do nothing;
  return public.me();
end $$;

-- ── me: + needs_details (no name or phone on file yet) ──
create or replace function public.me() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p.id is null then jsonb_build_object('user_id', auth.uid(), 'profile', false)
  else jsonb_build_object(
    'user_id', p.id, 'profile', true, 'role', p.role,
    'contact', jsonb_build_object('id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone,
      'is_member', public._is_member(c), 'member_until', c.member_until,
      'strikes', public._strikes(c.id, c.club_id), 'needs_consent', c.consent_at is null,
      'needs_details', coalesce(c.name, '') = '' or c.phone is null))
  end
  from (select auth.uid() as uid) u
  left join public.profiles p on p.id = u.uid
  left join public.contacts c on c.id = p.contact_id
$$;

-- ── reminders, queued once each by the sweep cron ──
--  reminder:         reminder_min (180) before the game, unless booked less than reminder_skip_min (360) ahead
--  refund_deadline:  refund_reminder_min (720) before the fee stops being refundable, if paid before that
create or replace function public.queue_reminders() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r record; n_game int := 0; n_refund int := 0; cfg jsonb; deadline timestamptz;
begin
  for r in select b.id, b.club_id, lower(b.slot) as starts, b.created_at, b.dp_status, b.dp_at
           from public.bookings b
           where b.status = 'confirmed' and b.contact_id is not null
             and lower(b.slot) > now() and lower(b.slot) < now() + interval '4 days' loop
    cfg := public._cfg(r.club_id);
    if r.starts - make_interval(mins => coalesce((cfg->>'reminder_min')::int, 180)) <= now()
       and r.created_at < r.starts - make_interval(mins => coalesce((cfg->>'reminder_skip_min')::int, 360))
       and not exists (select 1 from public.notifications where booking_id = r.id and kind = 'reminder') then
      perform public._notify(r.id, 'reminder');
      n_game := n_game + 1;
    end if;
    if r.dp_status = 'verified' then
      deadline := r.starts - make_interval(mins => coalesce((cfg->>'dp_refund_min')::int, 1440));
      if deadline > now()
         and deadline - make_interval(mins => coalesce((cfg->>'refund_reminder_min')::int, 720)) <= now()
         and r.dp_at < deadline - make_interval(mins => coalesce((cfg->>'refund_reminder_min')::int, 720))
         and not exists (select 1 from public.notifications where booking_id = r.id and kind = 'refund_deadline') then
        perform public._notify(r.id, 'refund_deadline', jsonb_build_object('refund_by', deadline));
        n_refund := n_refund + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('reminder', n_game, 'refund_deadline', n_refund);
end $$;

revoke all on function public.queue_reminders(), public._ph_mobile(text) from public, anon, authenticated;
