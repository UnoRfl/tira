-- Down payment (DP) by GCash/Maya, confirmed by the desk, plus no-show fixes.
-- Safe to re-run (demo mode runs it on every open).
--
-- DP flow: held → confirm → awaiting_dp (slot held dp_pay_min, default 20 min)
--          → player types the GCash/Maya reference (submit_dp) → slot locked while the desk checks
--          → desk verify_dp → confirmed  |  desk reject_dp → cancelled (+ a strike if a reference was typed)
--          No reference in time → expired, slot freed.
-- Who pays a DP (config): prime time, bookings of dp_min_minutes or longer, anyone with a strike, or everyone.
-- Off until the club sets dp_enabled = true and its GCash details.
-- Test mode: with dp_enabled false, emails listed in dp_testers still get the fee. The pay-to details
-- (number, name, QR) then reach only them, inside their own booking, never the public club_info.
-- Refunds: player cancels dp_refund_min (24 h) or more ahead → refund_due; later → forfeited.
--          Club cancels, or the desk had not checked the reference yet → refund_due. No-show → forfeited.
--          The desk settles refund_due as refunded (sent back) or forfeited (kept).
-- No-shows: marking one frees the rest of the court time and the player's later bookings that day.
--           A no-show the desk never reviews is recorded automatically no_show_auto_hours after the end.

alter table public.bookings add column if not exists dp_cents  int  not null default 0;
alter table public.bookings add column if not exists dp_ref    text;
alter table public.bookings add column if not exists dp_status text not null default 'none';
alter table public.bookings add column if not exists dp_at     timestamptz;

alter table public.bookings drop constraint if exists bookings_status_check;
alter table public.bookings add constraint bookings_status_check check (status in
  ('held','awaiting_dp','confirmed','checked_in','completed','cancelled','expired','no_show','needs_review'));
alter table public.bookings drop constraint if exists bookings_dp_status_check;
alter table public.bookings add constraint bookings_dp_status_check check (dp_status in
  ('none','due','submitted','verified','rejected','refund_due','refunded','forfeited'));
create index if not exists bookings_dp_ref on public.bookings (club_id, dp_ref) where dp_ref is not null;
create index if not exists bookings_dp_open on public.bookings (club_id) where status = 'awaiting_dp' or dp_status = 'refund_due';

create or replace function public._cfg(p_club uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select '{
    "member_window_days": 7, "public_window_days": 3,
    "hold_minutes": 5, "pre_verify_hold_min": 3,
    "slot_minutes": [60, 90], "start_granularity_min": 30,
    "max_active_per_contact": 3, "max_minutes_per_day": 120,
    "holds_per_min_per_contact": 5, "unverified_holds_per_ip_10min": 3,
    "price_per_hour_cents": 50000, "rates": [],
    "prime_time": [], "prime_requires": "verified",
    "cancel_cutoff_min": 240, "no_show_grace_min": 15,
    "strikes_ban_threshold": 3, "strike_days": 90,
    "no_show_auto_hours": 12,
    "dp_enabled": false, "dp_per_hour_cents": 25000,
    "dp_for_all": false, "dp_for_prime": true, "dp_min_minutes": 90, "dp_for_strikes": true,
    "dp_pay_min": 20, "dp_refund_min": 1440,
    "dp_gcash_name": "", "dp_gcash_number": "", "dp_qr": "", "dp_testers": [],
    "otp_channel": "email"
  }'::jsonb || coalesce((select config from public.clubs where id = p_club), '{}'::jsonb)
$$;

-- A rejected DP reference (typed but never paid) counts as a strike, like a no-show.
create or replace function public._strikes(p_contact uuid, p_club uuid) returns int
language sql stable set search_path = public, pg_temp as $$
  select count(*)::int from public.bookings
  where contact_id = p_contact and (status = 'no_show' or dp_status = 'rejected')
    and upper(slot) > now() - make_interval(days => (public._cfg(p_club)->>'strike_days')::int)
$$;

-- DP owed for this slot, in cents (0 = none).
create or replace function public._dp_due(p_club uuid, p_contact uuid, p_slot tstzrange) returns int
language plpgsql stable set search_path = public, pg_temp as $$
declare cfg jsonb := public._cfg(p_club); mins int := (extract(epoch from upper(p_slot) - lower(p_slot)) / 60)::int;
begin
  if not coalesce((cfg->>'dp_enabled')::boolean, false)
     and not exists (select 1 from public.contacts c where c.id = p_contact and c.email is not null
                     and lower(c.email) in (select lower(x) from jsonb_array_elements_text(coalesce(cfg->'dp_testers', '[]')) x)) then
    return 0;
  end if;
  if not (coalesce((cfg->>'dp_for_all')::boolean, false)
          or (coalesce((cfg->>'dp_for_prime')::boolean, false) and public._is_prime(p_club, p_slot))
          or mins >= coalesce((cfg->>'dp_min_minutes')::int, 100000)
          or (coalesce((cfg->>'dp_for_strikes')::boolean, false) and p_contact is not null
              and public._strikes(p_contact, p_club) > 0)) then
    return 0;
  end if;
  return least(public._price(p_club, p_slot), (cfg->>'dp_per_hour_cents')::int * mins / 60);
end $$;

-- Cut a no-show's court time back to now (rounded down to the half hour) so the rest can be sold.
create or replace function public._free_rest(p_booking uuid) returns void
language plpgsql volatile set search_path = public, pg_temp as $$
declare cb public.court_blocks; cut timestamptz;
begin
  for cb in select * from public.court_blocks where ref_id = p_booking and kind = 'booking' and status = 'active' loop
    cut := date_bin(make_interval(mins => (public._cfg(cb.club_id)->>'start_granularity_min')::int), now(),
                    timestamptz '2000-01-01 00:00:00+08');
    if cut <= lower(cb.slot) then
      update public.court_blocks set status = 'released' where id = cb.id;
    elsif cut < upper(cb.slot) then
      update public.court_blocks set slot = tstzrange(lower(cb.slot), cut, '[)') where id = cb.id;
    end if;
  end loop;
end $$;

create or replace function public._booking_json(p_id uuid, p_with_contact boolean default false) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', b.id, 'ref_code', b.ref_code, 'status', b.status,
    'court_id', b.court_id, 'court_name', ct.name,
    'start', lower(b.slot), 'end', upper(b.slot),
    'price_cents', b.price_cents, 'currency', b.currency, 'paid_status', b.paid_status,
    'source', b.source,
    'hold_expires_at', (select cb.hold_expires_at from public.court_blocks cb
                        where cb.ref_id = b.id and cb.kind = 'booking' and cb.status = 'held' limit 1),
    'dp_cents', case when b.status = 'held' then public._dp_due(b.club_id, b.contact_id, b.slot) else b.dp_cents end,
    'dp_status', b.dp_status, 'dp_ref', b.dp_ref, 'dp_at', b.dp_at,
    'pay_to', case when b.status = 'awaiting_dp' then (select jsonb_build_object('name', x->>'dp_gcash_name',
                'number', x->>'dp_gcash_number', 'qr', x->>'dp_qr') from (select public._cfg(b.club_id) x) q) end
  ) || case when p_with_contact then jsonb_build_object(
    'contact_id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone,
    'is_member', coalesce(public._is_member(c), false),
    'strikes', case when c.id is null then 0 else public._strikes(c.id, b.club_id) end)
  else '{}'::jsonb end
  from public.bookings b
  join public.courts ct on ct.id = b.court_id
  left join public.contacts c on c.id = b.contact_id
  where b.id = p_id
$$;

create or replace function public.club_info(p_club uuid default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', cl.id, 'name', cl.name, 'timezone', cl.timezone, 'currency', cl.currency,
    'price_per_hour_cents', cfg->'price_per_hour_cents', 'slot_minutes', cfg->'slot_minutes',
    'granularity', cfg->'start_granularity_min', 'public_window_days', cfg->'public_window_days',
    'member_window_days', cfg->'member_window_days', 'otp_channel', cfg->'otp_channel',
    'cancel_cutoff_min', cfg->'cancel_cutoff_min',
    'dp', jsonb_build_object(
      'enabled', coalesce((cfg->>'dp_enabled')::boolean, false), 'per_hour_cents', cfg->'dp_per_hour_cents',
      'for_all', cfg->'dp_for_all', 'for_prime', cfg->'dp_for_prime', 'min_minutes', cfg->'dp_min_minutes',
      'for_strikes', cfg->'dp_for_strikes', 'pay_min', cfg->'dp_pay_min', 'refund_min', cfg->'dp_refund_min',
      -- pay-to details are public only once the fee is on for everyone (test mode keeps them private)
      'gcash_name', case when (cfg->>'dp_enabled')::boolean then cfg->'dp_gcash_name' else '""'::jsonb end,
      'gcash_number', case when (cfg->>'dp_enabled')::boolean then cfg->'dp_gcash_number' else '""'::jsonb end,
      'qr', case when (cfg->>'dp_enabled')::boolean then cfg->'dp_qr' else '""'::jsonb end),
    'courts', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort, name), '[]')
               from public.courts where club_id = cl.id and active))
  from public.clubs cl, lateral (select public._cfg(cl.id) as cfg) x
  where p_club is null or cl.id = p_club
  order by cl.name limit 1
$$;

create or replace function public._lazy_expire(p_court uuid, p_slot tstzrange) returns void
language sql volatile set search_path = public, pg_temp as $$
  with rel as (
    update public.court_blocks set status = 'released', hold_expires_at = null
    where court_id = p_court and status = 'held' and hold_expires_at < now() and slot && p_slot
    returning ref_id, kind
  )
  update public.bookings set status = 'expired', dp_status = case when dp_status = 'due' then 'none' else dp_status end
  where id in (select ref_id from rel where kind = 'booking') and status in ('held','awaiting_dp')
$$;

-- Confirm: straight to 'confirmed', or to 'awaiting_dp' when this slot needs a down payment.
create or replace function public.confirm_booking(p_booking uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact(); b public.bookings; cfg jsonb; v_dp int; v_until timestamptz;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or (b.contact_id is distinct from c.id and not public._is_staff()) then raise exception 'not_yours'; end if;
  if b.status in ('confirmed','awaiting_dp') then return public._booking_json(b.id); end if;
  if b.status <> 'held' then raise exception 'hold_expired'; end if;
  if b.contact_id is null then raise exception 'sign_in_required'; end if;
  cfg := public._cfg(b.club_id);
  v_dp := public._dp_due(b.club_id, b.contact_id, b.slot);
  if v_dp > 0 then
    -- one unpaid DP at a time, so nobody parks several slots behind fake payments
    if exists (select 1 from public.bookings o join public.court_blocks cb on cb.ref_id = o.id and cb.kind = 'booking'
               where o.contact_id = b.contact_id and o.status = 'awaiting_dp' and o.id <> b.id
                 and cb.status in ('held','active') and (cb.hold_expires_at is null or cb.hold_expires_at > now())) then
      raise exception 'dp_pending_other';
    end if;
    v_until := now() + make_interval(mins => (cfg->>'dp_pay_min')::int);
    update public.court_blocks set hold_expires_at = v_until
    where ref_id = b.id and kind = 'booking' and status = 'held' and hold_expires_at > now();
    if not found then raise exception 'hold_expired'; end if;
    update public.bookings set status = 'awaiting_dp', dp_cents = v_dp, dp_status = 'due' where id = b.id;
    perform public._notify(b.id, 'dp_due', jsonb_build_object('gcash_name', cfg->>'dp_gcash_name',
      'gcash_number', cfg->>'dp_gcash_number', 'pay_by', v_until));
    perform public._audit(b.club_id, 'dp_due', b.id, jsonb_build_object('dp_cents', v_dp));
    return public._booking_json(b.id);
  end if;
  update public.court_blocks set status = 'active', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status = 'held' and hold_expires_at > now();
  if not found then raise exception 'hold_expired'; end if;
  update public.bookings set status = 'confirmed',
         paid_status = case when price_cents = 0 then 'free' else 'unpaid' end
  where id = b.id;
  perform public._notify(b.id, 'booking_confirmed');
  perform public._audit(b.club_id, 'confirm', b.id);
  return public._booking_json(b.id);
end $$;

-- Player: "I sent it, here's the reference." Locks the slot until the desk checks.
create or replace function public.submit_dp(p_booking uuid, p_ref text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact(); b public.bookings;
        v_ref text := upper(regexp_replace(coalesce(p_ref, ''), '[^0-9A-Za-z]', '', 'g'));
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or c.id is null or b.contact_id is distinct from c.id then raise exception 'not_yours'; end if;
  if b.status <> 'awaiting_dp' or b.dp_status <> 'due' then raise exception 'not_awaiting_dp'; end if;
  if length(v_ref) < 6 or length(v_ref) > 30 then raise exception 'dp_ref_bad'; end if;
  if exists (select 1 from public.bookings where club_id = b.club_id and dp_ref = v_ref and id <> b.id
             and dp_status <> 'none') then
    raise exception 'dp_ref_used';
  end if;
  update public.court_blocks set status = 'active', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status = 'held' and hold_expires_at > now();
  if not found then raise exception 'hold_expired'; end if;
  update public.bookings set dp_ref = v_ref, dp_status = 'submitted', dp_at = now() where id = b.id;
  perform public._audit(b.club_id, 'dp_submitted', b.id, jsonb_build_object('ref', v_ref));
  return public._booking_json(b.id);
end $$;

-- Desk: the money is in the club's GCash/Maya.
create or replace function public.verify_dp(p_booking uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings;
begin
  perform public._require_staff();
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.status <> 'awaiting_dp' or b.dp_status not in ('due','submitted') then raise exception 'not_awaiting_dp'; end if;
  update public.court_blocks set status = 'active', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status in ('held','active')
    and (hold_expires_at is null or hold_expires_at > now());
  if not found then raise exception 'hold_expired'; end if;
  update public.bookings set status = 'confirmed', dp_status = 'verified', dp_at = coalesce(dp_at, now()),
         paid_status = 'unpaid' where id = b.id;
  perform public._notify(b.id, 'booking_confirmed');
  perform public._audit(b.club_id, 'dp_verified', b.id);
  return public._booking_json(b.id, true);
end $$;

-- Desk: no such payment. Frees the slot; a reference that was typed but never paid is a strike.
create or replace function public.reject_dp(p_booking uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings;
begin
  perform public._require_staff();
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.status <> 'awaiting_dp' then raise exception 'not_awaiting_dp'; end if;
  update public.court_blocks set status = 'released', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status in ('held','active');
  update public.bookings set status = 'cancelled',
         dp_status = case when dp_status = 'submitted' then 'rejected' else 'none' end
  where id = b.id;
  perform public._notify(b.id, 'dp_rejected');
  perform public._audit(b.club_id, 'dp_rejected', b.id);
  return public._booking_json(b.id, true);
end $$;

-- Desk: a refund_due DP was sent back ('refunded') or kept after all ('forfeited').
create or replace function public.settle_dp(p_booking uuid, p_outcome text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings;
begin
  perform public._require_staff();
  if p_outcome not in ('refunded','forfeited') then raise exception 'bad_outcome'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.dp_status <> 'refund_due' then raise exception 'nothing_to_refund'; end if;
  update public.bookings set dp_status = p_outcome where id = b.id;
  perform public._audit(b.club_id, 'dp_' || p_outcome, b.id);
  return public._booking_json(b.id, true);
end $$;

create or replace function public.cancel_booking(p_booking uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact(); b public.bookings; staff boolean := public._is_staff();
        by_club boolean; v_dp text;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or (not staff and (c.id is null or b.contact_id is distinct from c.id)) then raise exception 'not_yours'; end if;
  by_club := staff and b.contact_id is distinct from c.id;
  -- staff may also void a checked-in booking, or free a court nobody turned up for
  if b.status not in ('held','confirmed','awaiting_dp') and not (staff and b.status in ('checked_in','needs_review')) then
    raise exception 'cannot_cancel';
  end if;
  if b.status = 'confirmed' and not staff
     and lower(b.slot) - now() < make_interval(mins => (public._cfg(b.club_id)->>'cancel_cutoff_min')::int) then
    raise exception 'past_cutoff';
  end if;
  v_dp := case
    when b.dp_status = 'due' then 'none'
    when b.dp_status = 'submitted' then 'refund_due'                    -- the desk had not checked it yet
    when b.dp_status = 'verified' then
      case when by_club or lower(b.slot) - now() >= make_interval(mins => (public._cfg(b.club_id)->>'dp_refund_min')::int)
           then 'refund_due' else 'forfeited' end
    else b.dp_status end;
  update public.court_blocks set status = 'released', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status in ('held','active');
  update public.bookings set status = 'cancelled', dp_status = v_dp where id = b.id;
  if b.status = 'confirmed' or (b.status = 'awaiting_dp' and b.dp_status = 'submitted') then
    perform public._notify(b.id, case when by_club then 'cancelled_by_club' else 'cancelled' end);
  end if;
  perform public._audit(b.club_id, 'cancel', b.id, jsonb_build_object('dp', v_dp));
  return public._booking_json(b.id);
end $$;

-- No-show: strike, DP kept, the rest of the court time freed, and (by default) the player's
-- later bookings that day released too, so a 2-hour no-show doesn't leave the court empty.
drop function if exists public.review_booking(uuid, boolean);
create or replace function public.review_booking(p_booking uuid, p_no_show boolean, p_release_later boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings; o record; tz text; n int := 0;
begin
  perform public._require_staff();
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.status <> 'needs_review' then raise exception 'not_in_review'; end if;
  if not p_no_show then
    update public.bookings set status = 'completed' where id = b.id;
    perform public._audit(b.club_id, 'attended', b.id);
    return public._booking_json(b.id, true);
  end if;
  tz := public._tz(b.club_id);
  update public.bookings set status = 'no_show',
         dp_status = case when dp_status = 'verified' then 'forfeited' else dp_status end
  where id = b.id;
  perform public._free_rest(b.id);
  if p_release_later and b.contact_id is not null then
    for o in select id from public.bookings
             where contact_id = b.contact_id and club_id = b.club_id and id <> b.id and status = 'confirmed'
               and lower(slot) >= lower(b.slot)
               and (lower(slot) at time zone tz)::date = (lower(b.slot) at time zone tz)::date
             for update loop
      update public.court_blocks set status = 'released', hold_expires_at = null
      where ref_id = o.id and kind = 'booking' and status in ('held','active');
      update public.bookings set status = 'cancelled',
             dp_status = case when dp_status = 'verified' then 'forfeited' else dp_status end
      where id = o.id;
      perform public._notify(o.id, 'released_no_show');
      perform public._audit(b.club_id, 'released_after_no_show', o.id, jsonb_build_object('no_show', b.id));
      n := n + 1;
    end loop;
  end if;
  perform public._notify(b.id, 'no_show', jsonb_build_object('strikes', public._strikes(b.contact_id, b.club_id),
    'limit', (public._cfg(b.club_id)->>'strikes_ban_threshold')::int));
  perform public._audit(b.club_id, 'no_show', b.id, jsonb_build_object('released_later', n));
  return public._booking_json(b.id, true) || jsonb_build_object('released_later', n);
end $$;

create or replace function public.sweep() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n_exp int; n_rev int; n_done int; n_auto int := 0; r record; h int;
begin
  with rel as (
    update public.court_blocks set status = 'released', hold_expires_at = null
    where status = 'held' and hold_expires_at < now() returning ref_id, kind
  ), b as (
    update public.bookings set status = 'expired', dp_status = case when dp_status = 'due' then 'none' else dp_status end
    where id in (select ref_id from rel where kind = 'booking') and status in ('held','awaiting_dp') returning 1
  ) select count(*) into n_exp from b;
  update public.bookings b set status = 'needs_review'
  where status = 'confirmed'
    and lower(slot) + make_interval(mins => (public._cfg(b.club_id)->>'no_show_grace_min')::int) < now();
  get diagnostics n_rev = row_count;
  -- nobody reviewed it: it was a no-show
  for r in select id, club_id, contact_id, upper(slot) as ends from public.bookings
           where status = 'needs_review' and upper(slot) < now() for update loop
    h := coalesce((public._cfg(r.club_id)->>'no_show_auto_hours')::int, 0);
    continue when h <= 0 or r.ends + make_interval(hours => h) > now();
    update public.bookings set status = 'no_show',
           dp_status = case when dp_status = 'verified' then 'forfeited' else dp_status end
    where id = r.id;
    if r.contact_id is not null then
      perform public._notify(r.id, 'no_show', jsonb_build_object('strikes', public._strikes(r.contact_id, r.club_id),
        'limit', (public._cfg(r.club_id)->>'strikes_ban_threshold')::int));
    end if;
    insert into public.audit_log (club_id, actor, action, ref) values (r.club_id, null, 'auto_no_show', r.id);
    n_auto := n_auto + 1;
  end loop;
  update public.bookings set status = 'completed' where status = 'checked_in' and upper(slot) < now();
  get diagnostics n_done = row_count;
  return jsonb_build_object('expired', n_exp, 'needs_review', n_rev, 'auto_no_show', n_auto, 'completed', n_done);
end $$;

create or replace function public.desk_day(p_club uuid, p_date date) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare tz text := public._tz(p_club); d0 timestamptz; d1 timestamptz;
begin
  perform public._require_staff();
  perform public.sweep();
  d0 := p_date::timestamp at time zone tz;
  d1 := (p_date + 1)::timestamp at time zone tz;
  return jsonb_build_object(
    'bookings', (select coalesce(jsonb_agg(public._booking_json(id, true) order by lower(slot), court_id), '[]')
                 from public.bookings where club_id = p_club and slot && tstzrange(d0, d1)
                   and status not in ('expired','cancelled')),
    'blackouts', (select coalesce(jsonb_agg(jsonb_build_object('court_id', cb.court_id, 'start', lower(cb.slot),
                    'end', upper(cb.slot), 'reason', bo.reason, 'id', bo.id) order by lower(cb.slot)), '[]')
                  from public.court_blocks cb join public.blackouts bo on bo.id = cb.ref_id
                  where cb.club_id = p_club and cb.kind = 'blackout' and cb.status = 'active' and cb.slot && tstzrange(d0, d1)),
    'needs_review', (select coalesce(jsonb_agg(public._booking_json(id, true) order by lower(slot)), '[]')
                     from public.bookings where club_id = p_club and status = 'needs_review'),
    'dp_queue', (select coalesce(jsonb_agg(public._booking_json(id, true) order by dp_status desc, dp_at, lower(slot)), '[]')
                 from public.bookings where club_id = p_club and status = 'awaiting_dp'),
    'refunds', (select coalesce(jsonb_agg(public._booking_json(id, true) order by lower(slot)), '[]')
                from public.bookings where club_id = p_club and dp_status = 'refund_due'));
end $$;

revoke all on function public._dp_due(uuid, uuid, tstzrange), public._free_rest(uuid),
  public.submit_dp(uuid, text), public.verify_dp(uuid), public.reject_dp(uuid), public.settle_dp(uuid, text),
  public.review_booking(uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.submit_dp(uuid, text), public.verify_dp(uuid), public.reject_dp(uuid),
  public.settle_dp(uuid, text), public.review_booking(uuid, boolean, boolean) to authenticated;
