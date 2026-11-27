-- 000012 (2026-11-28): cancellation reasons, promo email opt-in + sending, a fuller audit trail,
-- and the desk's History feed. Re-runnable: demo mode runs it on every open (after 000009/000010,
-- which recreate the 1-arg cancel_booking, so this file drops it again each time).

alter table public.bookings add column if not exists cancel_reason text;
alter table public.contacts add column if not exists promo_opt_in boolean not null default false;
alter table public.contacts add column if not exists promo_at timestamptz;
create index if not exists audit_log_club_at on public.audit_log (club_id, at desc);

-- ── booking json: + cancel_reason ──
create or replace function public._booking_json(p_id uuid, p_with_contact boolean default false) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', b.id, 'ref_code', b.ref_code, 'status', b.status,
    'court_id', b.court_id, 'court_name', ct.name,
    'start', lower(b.slot), 'end', upper(b.slot),
    'price_cents', b.price_cents, 'currency', b.currency, 'paid_status', b.paid_status,
    'source', b.source, 'cancel_reason', b.cancel_reason,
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

-- ── cancel_booking: + optional reason (stored, emailed, logged) ──
drop function if exists public.cancel_booking(uuid);
create or replace function public.cancel_booking(p_booking uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact(); b public.bookings; staff boolean := public._is_staff();
        by_club boolean; v_dp text; v_reason text := nullif(left(trim(coalesce(p_reason, '')), 200), '');
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or (not staff and (c.id is null or b.contact_id is distinct from c.id)) then raise exception 'not_yours'; end if;
  by_club := staff and b.contact_id is distinct from c.id;
  if b.status not in ('held','confirmed','awaiting_dp') and not (staff and b.status in ('checked_in','needs_review')) then
    raise exception 'cannot_cancel';
  end if;
  if b.status = 'confirmed' and not staff
     and lower(b.slot) - now() < make_interval(mins => (public._cfg(b.club_id)->>'cancel_cutoff_min')::int) then
    raise exception 'past_cutoff';
  end if;
  v_dp := case
    when b.dp_status = 'due' then 'none'
    when b.dp_status = 'submitted' then 'refund_due'
    when b.dp_status = 'verified' then
      case when by_club or lower(b.slot) - now() >= make_interval(mins => (public._cfg(b.club_id)->>'dp_refund_min')::int)
           then 'refund_due' else 'forfeited' end
    else b.dp_status end;
  update public.court_blocks set status = 'released', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status in ('held','active');
  update public.bookings set status = 'cancelled', dp_status = v_dp, cancel_reason = v_reason where id = b.id;
  if b.status = 'confirmed' or (b.status = 'awaiting_dp' and b.dp_status = 'submitted') then
    perform public._notify(b.id, case when by_club then 'cancelled_by_club' else 'cancelled' end,
      case when v_reason is null then '{}'::jsonb else jsonb_build_object('reason', v_reason) end);
  end if;
  perform public._audit(b.club_id, case when b.status = 'held' then 'release' else 'cancel' end, b.id,
    jsonb_build_object('dp', v_dp, 'from', b.status, 'by_club', by_club) || case when v_reason is null then '{}'::jsonb else jsonb_build_object('reason', v_reason) end);
  return public._booking_json(b.id);
end $$;


-- ── rejecting a reservation fee: + optional reason ──
drop function if exists public.reject_dp(uuid);
create or replace function public.reject_dp(p_booking uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings; v_reason text := nullif(left(trim(coalesce(p_reason, '')), 200), '');
begin
  perform public._require_staff();
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.status <> 'awaiting_dp' then raise exception 'not_awaiting_dp'; end if;
  update public.court_blocks set status = 'released', hold_expires_at = null
  where ref_id = b.id and kind = 'booking' and status in ('held','active');
  update public.bookings set status = 'cancelled', cancel_reason = v_reason,
         dp_status = case when dp_status = 'submitted' then 'rejected' else 'none' end
  where id = b.id;
  perform public._notify(b.id, 'dp_rejected', case when v_reason is null then '{}'::jsonb else jsonb_build_object('reason', v_reason) end);
  perform public._audit(b.club_id, 'dp_rejected', b.id, case when v_reason is null then '{}'::jsonb else jsonb_build_object('reason', v_reason) end);
  return public._booking_json(b.id, true);
end $$;

-- ── reopening a blocked court is logged too ──
create or replace function public.remove_blackout(p_blackout uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare bo public.blackouts;
begin
  perform public._require_staff();
  select * into bo from public.blackouts where id = p_blackout;
  update public.court_blocks set status = 'released' where ref_id = p_blackout and kind = 'blackout' and status = 'active';
  if bo.id is not null then perform public._audit(bo.club_id, 'reopen', bo.id, jsonb_build_object('reason', bo.reason)); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ── promo emails: opt-in on the contact, staff queue one email per opted-in contact ──
create or replace function public.set_promo(p_opt_in boolean) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact();
begin
  if c.id is null then raise exception 'sign_in_required'; end if;
  if c.promo_opt_in is distinct from coalesce(p_opt_in, false) then
    update public.contacts set promo_opt_in = coalesce(p_opt_in, false), promo_at = now() where id = c.id;
    perform public._audit(c.club_id, case when p_opt_in then 'promo_on' else 'promo_off' end, c.id);
  end if;
  return public.me();
end $$;

create or replace function public.promo_audience(p_club uuid) returns int
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_staff();
  return (select count(*) from public.contacts where club_id = p_club and promo_opt_in and email is not null);
end $$;

create or replace function public.queue_promo(p_club uuid, p_subject text, p_body text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s text := nullif(left(trim(coalesce(p_subject, '')), 120), ''); m text := nullif(left(trim(coalesce(p_body, '')), 2000), ''); n int;
begin
  perform public._require_staff();
  if s is null or m is null then raise exception 'promo_empty'; end if;
  if exists (select 1 from public.audit_log where club_id = p_club and action = 'promo_sent' and at > now() - interval '10 minutes') then
    raise exception 'promo_too_soon';
  end if;
  insert into public.notifications (club_id, contact_id, kind, payload)
  select p_club, id, 'promo', jsonb_build_object('subject', s, 'body', m)
  from public.contacts where club_id = p_club and promo_opt_in and email is not null;
  get diagnostics n = row_count;
  perform public._audit(p_club, 'promo_sent', null, jsonb_build_object('subject', s, 'count', n));
  return jsonb_build_object('queued', n);
end $$;

-- ── me: + promo_opt_in ──
create or replace function public.me() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p.id is null then jsonb_build_object('user_id', auth.uid(), 'profile', false)
  else jsonb_build_object(
    'user_id', p.id, 'profile', true, 'role', p.role,
    'contact', jsonb_build_object('id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone,
      'is_member', public._is_member(c), 'member_until', c.member_until,
      'strikes', public._strikes(c.id, c.club_id), 'needs_consent', c.consent_at is null,
      'needs_details', coalesce(c.name, '') = '' or c.phone is null, 'promo_opt_in', c.promo_opt_in))
  end
  from (select auth.uid() as uid) u
  left join public.profiles p on p.id = u.uid
  left join public.contacts c on c.id = p.contact_id
$$;

-- ── audit triggers: the events no RPC logs itself (new holds, system status changes, sign-ups) ──
create or replace function public._audit_booking_trg() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'held' then
      insert into public.audit_log (club_id, actor, action, ref, detail)
      values (new.club_id, auth.uid(), 'hold', new.id, jsonb_build_object('source', new.source));
    end if;
  elsif new.status is distinct from old.status
        and (new.status in ('expired', 'needs_review') or (new.status = 'completed' and old.status = 'checked_in')) then
    insert into public.audit_log (club_id, actor, action, ref, detail)
    values (new.club_id, null, 'auto_' || new.status, new.id, jsonb_build_object('from', old.status));
  end if;
  return null;
end $$;
drop trigger if exists audit_booking on public.bookings;
create trigger audit_booking after insert or update of status on public.bookings
  for each row execute function public._audit_booking_trg();

create or replace function public._audit_profile_trg() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.audit_log (club_id, actor, action, ref)
  select c.club_id, new.id, 'sign_up', c.id from public.contacts c where c.id = new.contact_id;
  return null;
end $$;
drop trigger if exists audit_profile on public.profiles;
create trigger audit_profile after insert on public.profiles
  for each row execute function public._audit_profile_trg();

-- ── desk History: every logged event in a date range, newest first, with who / what / which booking ──
create or replace function public.desk_log(p_club uuid, p_from date, p_to date, p_q text default null, p_limit int default 500)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare tz text := public._tz(p_club); q text := nullif(lower(trim(coalesce(p_q, ''))), '');
begin
  perform public._require_staff();
  return (select coalesce(jsonb_agg(s.x order by s.at desc, s.id desc), '[]') from (
    select a.at, a.id, jsonb_build_object(
      'id', a.id, 'at', a.at, 'action', a.action, 'detail', a.detail,
      'actor', case when a.actor is null then null else coalesce(nullif(ac.name, ''), ac.email, 'Staff') end,
      'actor_role', pr.role, 'self', a.actor is not null and pr.contact_id = coalesce(b.contact_id, cc.id),
      'ref_code', b.ref_code, 'who', coalesce(nullif(bc.name, ''), nullif(cc.name, '')),
      'court', ct.name, 'start', lower(b.slot), 'end', upper(b.slot), 'blackout', bo.reason) as x
    from public.audit_log a
    left join public.profiles pr on pr.id = a.actor
    left join public.contacts ac on ac.id = pr.contact_id
    left join public.bookings b on b.id = a.ref
    left join public.contacts bc on bc.id = b.contact_id
    left join public.courts ct on ct.id = b.court_id
    left join public.blackouts bo on bo.id = a.ref
    left join public.contacts cc on cc.id = a.ref
    where a.club_id = p_club
      and a.at >= (p_from::timestamp at time zone tz) and a.at < ((p_to + 1)::timestamp at time zone tz)
      and (q is null or lower(concat_ws(' ', b.ref_code, bc.name, cc.name, ac.name, a.action, bo.reason, a.detail->>'reason', a.detail->>'subject')) like '%' || q || '%')
    order by a.at desc, a.id desc
    limit least(greatest(coalesce(p_limit, 500), 1), 2000)) s);
end $$;

revoke all on function public.cancel_booking(uuid, text), public.reject_dp(uuid, text), public.set_promo(boolean), public.promo_audience(uuid),
  public.queue_promo(uuid, text, text), public.desk_log(uuid, date, date, text, int),
  public._audit_booking_trg(), public._audit_profile_trg() from public, anon, authenticated;
grant execute on function public.cancel_booking(uuid, text), public.reject_dp(uuid, text), public.set_promo(boolean), public.promo_audience(uuid),
  public.queue_promo(uuid, text, text), public.desk_log(uuid, date, date, text, int) to authenticated;
