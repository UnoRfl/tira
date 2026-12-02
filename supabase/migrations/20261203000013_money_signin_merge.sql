-- 000013 (2026-12-03): owners' money view, easier sign-in, merging duplicate people.
-- Re-runnable: the demo runs it on every open.
--
--  · bookings.paid_at / paid_method: when and how the desk took the money (cash, GCash, Maya, bank, card)
--  · expenses, equipment (costing + monthly wear), daily_closes (cash drawer count) — owners only
--  · finance_overview / money_ledger / daily_close_report / record_daily_close — owners only
--  · sign-in no longer needs a name or phone; confirm_booking asks for them instead (details_required)
--  · search_contacts flags people sharing a phone; merge_contacts folds one into the other

-- ───────── payments: when + how ─────────
alter table public.bookings add column if not exists paid_at timestamptz;
alter table public.bookings add column if not exists paid_method text;
alter table public.bookings drop constraint if exists bookings_paid_method_check;
alter table public.bookings add constraint bookings_paid_method_check
  check (paid_method is null or paid_method in ('cash','gcash','maya','bank','card','other'));
-- old desk payments: time from the check-in log, else the game's end; method unknown → cash
update public.bookings b set
  paid_at = coalesce((select min(a.at) from public.audit_log a where a.ref = b.id and a.action = 'check_in' and (a.detail->>'paid')::boolean), upper(b.slot)),
  paid_method = coalesce(b.paid_method, 'cash')
where b.paid_status in ('paid_desk','paid_online') and b.paid_at is null;

create or replace function public._is_owner() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'owner')
$$;
create or replace function public._require_owner() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public._is_owner() then raise exception 'owner_only' using errcode = '42501'; end if;
end $$;

drop function if exists public.check_in(uuid, boolean);
create or replace function public.check_in(p_booking uuid, p_paid boolean default false, p_method text default 'cash') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings; m text := coalesce(nullif(lower(trim(p_method)), ''), 'cash');
begin
  perform public._require_staff();
  if m not in ('cash','gcash','maya','bank','card','other') then raise exception 'bad_method'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.status not in ('confirmed','needs_review','checked_in') then raise exception 'cannot_check_in'; end if;
  update public.bookings set status = 'checked_in',
         paid_at = case when p_paid and paid_status = 'unpaid' then now() else paid_at end,
         paid_method = case when p_paid and paid_status = 'unpaid' then m else paid_method end,
         paid_status = case when p_paid and paid_status = 'unpaid' then 'paid_desk' else paid_status end
  where id = b.id;
  perform public._audit(b.club_id, 'check_in', b.id, jsonb_build_object('paid', p_paid, 'method', case when p_paid then m end));
  return public._booking_json(b.id, true);
end $$;

-- ───────── costs ─────────
create table if not exists public.expenses (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs(id),
  spent_on     date not null,
  category     text not null check (category in ('equipment','repairs','utilities','staff','rent','supplies','marketing','fees','other')),
  label        text not null default '',
  amount_cents int  not null check (amount_cents > 0),
  method       text not null default 'cash' check (method in ('cash','gcash','maya','bank','card','other')),
  court_id     uuid references public.courts(id),
  created_by   uuid,
  created_at   timestamptz not null default now()
);
create index if not exists expenses_club_day on public.expenses (club_id, spent_on);

create table if not exists public.equipment (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs(id),
  name         text not null,
  qty          int  not null default 1 check (qty > 0),
  cost_cents   int  not null check (cost_cents >= 0),       -- total for all qty
  bought_on    date not null,
  life_months  int  not null default 12 check (life_months > 0),
  court_id     uuid references public.courts(id),
  retired_on   date,
  created_at   timestamptz not null default now()
);

create table if not exists public.daily_closes (
  club_id        uuid not null references public.clubs(id),
  day            date not null,
  expected_cents int  not null,
  counted_cents  int  not null,
  note           text not null default '',
  closed_by      uuid,
  closed_at      timestamptz not null default now(),
  primary key (club_id, day)
);
alter table public.expenses     enable row level security;
alter table public.equipment    enable row level security;
alter table public.daily_closes enable row level security;

-- Every peso in or out, one row each. Booking rows carry the court and the game's local weekday/hour.
--  fee:     reservation fee received by GCash/Maya (dp_at)
--  court:   the rest, taken at the desk (paid_at)
--  refund:  a fee sent back (when the desk marked it)
--  expense / equipment: money out
create or replace function public._money(p_club uuid, p_from timestamptz, p_to timestamptz)
returns table (at timestamptz, kind text, cents int, method text, court text, dow int, hr int, source text,
               booking uuid, ref_code text, who text, label text)
language sql stable security definer set search_path = public, pg_temp as $$
  with tz as (select public._tz(p_club) as z)
  select b.dp_at, 'fee', b.dp_cents, 'gcash', ct.name,
         extract(dow from lower(b.slot) at time zone tz.z)::int, extract(hour from lower(b.slot) at time zone tz.z)::int,
         b.source, b.id, b.ref_code, c.name, ''
  from public.bookings b cross join tz join public.courts ct on ct.id = b.court_id left join public.contacts c on c.id = b.contact_id
  where b.club_id = p_club and b.dp_cents > 0 and b.dp_status in ('verified','refund_due','refunded','forfeited')
    and b.dp_at >= p_from and b.dp_at < p_to
  union all
  select b.paid_at, 'court', b.price_cents - case when b.dp_status in ('verified','forfeited') then b.dp_cents else 0 end,
         coalesce(b.paid_method, 'cash'), ct.name,
         extract(dow from lower(b.slot) at time zone tz.z)::int, extract(hour from lower(b.slot) at time zone tz.z)::int,
         b.source, b.id, b.ref_code, c.name, ''
  from public.bookings b cross join tz join public.courts ct on ct.id = b.court_id left join public.contacts c on c.id = b.contact_id
  where b.club_id = p_club and b.paid_status in ('paid_desk','paid_online') and b.paid_at >= p_from and b.paid_at < p_to
    and b.price_cents - case when b.dp_status in ('verified','forfeited') then b.dp_cents else 0 end > 0
  union all
  select coalesce((select max(a.at) from public.audit_log a where a.ref = b.id and a.action = 'dp_refunded'), b.dp_at),
         'refund', -b.dp_cents, 'gcash', ct.name,
         extract(dow from lower(b.slot) at time zone tz.z)::int, extract(hour from lower(b.slot) at time zone tz.z)::int,
         b.source, b.id, b.ref_code, c.name, ''
  from public.bookings b cross join tz join public.courts ct on ct.id = b.court_id left join public.contacts c on c.id = b.contact_id
  where b.club_id = p_club and b.dp_status = 'refunded'
    and coalesce((select max(a.at) from public.audit_log a where a.ref = b.id and a.action = 'dp_refunded'), b.dp_at) >= p_from
    and coalesce((select max(a.at) from public.audit_log a where a.ref = b.id and a.action = 'dp_refunded'), b.dp_at) < p_to
  union all
  select (e.spent_on + time '12:00') at time zone tz.z, 'expense', -e.amount_cents, e.method, ct.name, null, null, null, null, null, null,
         e.category || case when e.label <> '' then ': ' || e.label else '' end
  from public.expenses e cross join tz left join public.courts ct on ct.id = e.court_id
  where e.club_id = p_club and (e.spent_on + time '12:00') at time zone tz.z >= p_from and (e.spent_on + time '12:00') at time zone tz.z < p_to
  union all
  select (q.bought_on + time '12:00') at time zone tz.z, 'equipment', -q.cost_cents, 'cash', ct.name, null, null, null, null, null, null,
         q.name || case when q.qty > 1 then ' ×' || q.qty else '' end
  from public.equipment q cross join tz left join public.courts ct on ct.id = q.court_id
  where q.club_id = p_club and q.cost_cents > 0
    and (q.bought_on + time '12:00') at time zone tz.z >= p_from and (q.bought_on + time '12:00') at time zone tz.z < p_to
$$;

create or replace function public._day_start(p_club uuid, p_day date) returns timestamptz
language sql stable set search_path = public, pg_temp as $$ select p_day::timestamp at time zone public._tz(p_club) $$;

-- The owners' overview for a date range (club-local days, inclusive), plus 24 months and all years for trends.
create or replace function public.finance_overview(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare tz text := public._tz(p_club); f timestamptz := public._day_start(p_club, p_from); t timestamptz := public._day_start(p_club, p_to + 1);
        len int := (p_to - p_from) + 1; pf timestamptz := public._day_start(p_club, p_from - ((p_to - p_from) + 1));
        res jsonb;
begin
  perform public._require_owner();
  res := (with _m as materialized (select * from public._money(p_club, f, t)) select jsonb_build_object(
    'totals', (select jsonb_build_object(
        'in', coalesce(sum(cents) filter (where cents > 0), 0),
        'refunds', coalesce(-sum(cents) filter (where kind = 'refund'), 0),
        'expenses', coalesce(-sum(cents) filter (where kind = 'expense'), 0),
        'equipment', coalesce(-sum(cents) filter (where kind = 'equipment'), 0),
        'out', coalesce(-sum(cents) filter (where cents < 0), 0),
        'net', coalesce(sum(cents), 0)) from _m),
    'prev', (select jsonb_build_object('in', coalesce(sum(cents) filter (where cents > 0), 0), 'out', coalesce(-sum(cents) filter (where cents < 0), 0),
        'net', coalesce(sum(cents), 0)) from public._money(p_club, pf, f)),
    -- court time actually used in the range (played or checked in)
    'play', (select jsonb_build_object(
        'hours', coalesce(round(sum(extract(epoch from upper(b.slot) - lower(b.slot)) / 3600)::numeric, 1), 0),
        'bookings', count(*),
        'open_hours', (select coalesce(sum(extract(epoch from (oh.closes - oh.opens)) / 3600), 0) * (select count(*) from public.courts where club_id = p_club and active)
                       from generate_series(p_from, p_to, interval '1 day') d join public.opening_hours oh on oh.club_id = p_club and oh.weekday = extract(dow from d)::int))
      from public.bookings b where b.club_id = p_club and b.status in ('checked_in','completed','needs_review')
        and lower(b.slot) >= f and lower(b.slot) < t),
    'by_court', (select coalesce(jsonb_agg(jsonb_build_object('court', court, 'cents', s) order by court), '[]')
      from (select court, sum(cents) s from _m where cents > 0 and court is not null and kind in ('fee','court') group by court) x),
    'by_hour', (select coalesce(jsonb_agg(jsonb_build_object('h', hr, 'cents', s) order by hr), '[]')
      from (select hr, sum(cents) s from _m where kind in ('fee','court') group by hr) x where hr is not null),
    'by_weekday', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'cents', s) order by dow), '[]')
      from (select dow, sum(cents) s from _m where kind in ('fee','court') group by dow) x where dow is not null),
    'heat', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'h', hr, 'cents', s)), '[]')
      from (select dow, hr, sum(cents) s from _m where kind in ('fee','court') and dow is not null group by dow, hr) x),
    'by_method', (select coalesce(jsonb_agg(jsonb_build_object('method', method, 'cents', s) order by s desc), '[]')
      from (select method, sum(cents) s from _m where cents > 0 group by method) x),
    'by_channel', (select coalesce(jsonb_agg(jsonb_build_object('source', source, 'cents', s) order by s desc), '[]')
      from (select coalesce(source, 'online') source, sum(cents) s from _m where kind in ('fee','court') group by 1) x),
    'by_day', (select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'in', coalesce(i, 0), 'out', coalesce(o, 0)) order by d), '[]')
      from generate_series(p_from, p_to, interval '1 day') d
      left join (select (at at time zone tz)::date dd, sum(cents) filter (where cents > 0) i, -sum(cents) filter (where cents < 0) o from _m group by 1) m on m.dd = d::date
      where len <= 120),
    'costs', (select coalesce(jsonb_agg(jsonb_build_object('category', k, 'cents', s) order by s desc), '[]')
      from (select case when kind = 'equipment' then 'equipment' when kind = 'refund' then 'refunds' else split_part(label, ':', 1) end k, -sum(cents) s
            from _m where cents < 0 group by 1) x),
    'top', (select coalesce(jsonb_agg(jsonb_build_object('who', who, 'cents', s, 'visits', v) order by s desc), '[]')
      from (select coalesce(nullif(who, ''), 'Walk-in') who, sum(cents) s, count(distinct booking) v from _m where kind in ('fee','court') group by 1 order by 2 desc limit 8) x),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', to_char(mm, 'YYYY-MM'), 'in', coalesce(i, 0), 'out', coalesce(o, 0)) order by mm), '[]')
      from generate_series(date_trunc('month', (now() at time zone tz)) - interval '23 months', date_trunc('month', (now() at time zone tz)), interval '1 month') mm
      left join (select date_trunc('month', at at time zone tz) k, sum(cents) filter (where cents > 0) i, -sum(cents) filter (where cents < 0) o
                 from public._money(p_club, public._day_start(p_club, (date_trunc('month', now() at time zone tz) - interval '23 months')::date), now() + interval '1 day') group by 1) m on m.k = mm),
    'years', (select coalesce(jsonb_agg(jsonb_build_object('y', y, 'in', i, 'out', o) order by y), '[]')
      from (select extract(year from at at time zone tz)::int y, coalesce(sum(cents) filter (where cents > 0), 0) i, coalesce(-sum(cents) filter (where cents < 0), 0) o
            from public._money(p_club, '2000-01-01'::timestamptz, now() + interval '1 day') group by 1) x),
    'open', (select jsonb_build_object(
        -- played or checked in, nothing taken at the desk yet
        'to_collect', coalesce(sum(b.price_cents - case when b.dp_status = 'verified' then b.dp_cents else 0 end)
                       filter (where b.paid_status = 'unpaid' and b.status in ('checked_in','completed','needs_review')), 0),
        -- confirmed games still to come
        'ahead', coalesce(sum(b.price_cents) filter (where b.status in ('confirmed','awaiting_dp') and lower(b.slot) > now()), 0),
        'ahead_n', count(*) filter (where b.status in ('confirmed','awaiting_dp') and lower(b.slot) > now()),
        'refunds_due', coalesce(sum(b.dp_cents) filter (where b.dp_status = 'refund_due'), 0),
        -- no-shows in the range, minus any fee they forfeited
        'no_show_lost', coalesce(sum(b.price_cents - case when b.dp_status in ('verified','forfeited') then b.dp_cents else 0 end)
                       filter (where b.status = 'no_show' and lower(b.slot) >= f and lower(b.slot) < t), 0))
      from public.bookings b where b.club_id = p_club),
    'gear', (select jsonb_build_object(
        'items', count(*) filter (where retired_on is null),
        'cost', coalesce(sum(cost_cents) filter (where retired_on is null), 0),
        -- monthly wear: cost spread over its life, for gear still in its life
        'monthly', coalesce(sum(round(cost_cents::numeric / life_months)) filter (where retired_on is null
                     and bought_on + make_interval(months => life_months) > (now() at time zone tz)::date), 0))
      from public.equipment where club_id = p_club)
  ));
  return res;
end $$;

create or replace function public.money_ledger(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  return (select coalesce(jsonb_agg(jsonb_build_object('at', at, 'kind', kind, 'cents', cents, 'method', method, 'court', court,
            'ref_code', ref_code, 'who', who, 'label', label) order by at desc), '[]')
          from public._money(p_club, public._day_start(p_club, p_from), public._day_start(p_club, p_to + 1)));
end $$;

create or replace function public.list_expenses(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'spent_on', e.spent_on, 'category', e.category, 'label', e.label,
            'amount_cents', e.amount_cents, 'method', e.method, 'court', ct.name) order by e.spent_on desc, e.created_at desc), '[]')
          from public.expenses e left join public.courts ct on ct.id = e.court_id
          where e.club_id = p_club and e.spent_on between p_from and p_to);
end $$;

create or replace function public.save_expense(p_club uuid, p_spent_on date, p_category text, p_label text, p_amount_cents int,
                                               p_method text default 'cash', p_court uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  perform public._require_owner();
  if coalesce(p_amount_cents, 0) <= 0 then raise exception 'amount_bad'; end if;
  insert into public.expenses (club_id, spent_on, category, label, amount_cents, method, court_id, created_by)
  values (p_club, coalesce(p_spent_on, (now() at time zone public._tz(p_club))::date), p_category, left(trim(coalesce(p_label, '')), 120),
          p_amount_cents, coalesce(nullif(p_method, ''), 'cash'), p_court, auth.uid()) returning id into v;
  perform public._audit(p_club, 'expense', v, jsonb_build_object('cents', p_amount_cents, 'category', p_category, 'label', p_label));
  return jsonb_build_object('id', v);
end $$;

create or replace function public.delete_expense(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare e public.expenses;
begin
  perform public._require_owner();
  delete from public.expenses where id = p_id returning * into e;
  if e.id is null then raise exception 'not_found'; end if;
  perform public._audit(e.club_id, 'expense_deleted', e.id, jsonb_build_object('cents', e.amount_cents, 'label', e.label));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.list_equipment(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare today date := (now() at time zone public._tz(p_club))::date;
begin
  perform public._require_owner();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'qty', q.qty, 'cost_cents', q.cost_cents,
            'bought_on', q.bought_on, 'life_months', q.life_months, 'court', ct.name, 'court_id', q.court_id, 'retired_on', q.retired_on,
            'monthly_cents', round(q.cost_cents::numeric / q.life_months),
            'used_pct', least(100, round(100.0 * ((today - q.bought_on)::numeric / 30.4375) / q.life_months)),
            'replace_on', q.bought_on + make_interval(months => q.life_months)) order by q.retired_on nulls first, q.bought_on desc), '[]')
          from public.equipment q left join public.courts ct on ct.id = q.court_id where q.club_id = p_club);
end $$;

create or replace function public.save_equipment(p_club uuid, p_id uuid, p_name text, p_qty int, p_cost_cents int, p_bought_on date,
                                                 p_life_months int, p_court uuid default null, p_retired_on date default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid := p_id;
begin
  perform public._require_owner();
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'name_required'; end if;
  if v is null then
    insert into public.equipment (club_id, name, qty, cost_cents, bought_on, life_months, court_id, retired_on)
    values (p_club, trim(p_name), greatest(coalesce(p_qty, 1), 1), greatest(coalesce(p_cost_cents, 0), 0),
            coalesce(p_bought_on, (now() at time zone public._tz(p_club))::date), greatest(coalesce(p_life_months, 12), 1), p_court, p_retired_on)
    returning id into v;
  else
    update public.equipment set name = trim(p_name), qty = greatest(coalesce(p_qty, 1), 1), cost_cents = greatest(coalesce(p_cost_cents, 0), 0),
           bought_on = coalesce(p_bought_on, bought_on), life_months = greatest(coalesce(p_life_months, 12), 1), court_id = p_court, retired_on = p_retired_on
    where id = v and club_id = p_club;
    if not found then raise exception 'not_found'; end if;
  end if;
  perform public._audit(p_club, 'equipment', v, jsonb_build_object('name', p_name, 'cents', p_cost_cents));
  return jsonb_build_object('id', v);
end $$;

create or replace function public.delete_equipment(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare q public.equipment;
begin
  perform public._require_owner();
  delete from public.equipment where id = p_id returning * into q;
  if q.id is null then raise exception 'not_found'; end if;
  perform public._audit(q.club_id, 'equipment_deleted', q.id, jsonb_build_object('name', q.name));
  return jsonb_build_object('ok', true);
end $$;

-- Daily close: what came in that day by method; expected cash in the drawer = cash in − cash spent.
create or replace function public.daily_close_report(p_club uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f timestamptz := public._day_start(p_club, p_day); t timestamptz := public._day_start(p_club, p_day + 1);
begin
  perform public._require_owner();
  return (select jsonb_build_object(
    'day', p_day,
    'by_method', (select coalesce(jsonb_agg(jsonb_build_object('method', method, 'in', i, 'out', o) order by method), '[]')
      from (select method, coalesce(sum(cents) filter (where cents > 0), 0) i, coalesce(-sum(cents) filter (where cents < 0), 0) o
            from public._money(p_club, f, t) group by method) x),
    'expected_cash', (select coalesce(sum(cents), 0) from public._money(p_club, f, t) where method = 'cash' and kind <> 'equipment'),
    'unpaid', (select count(*) from public.bookings where club_id = p_club and paid_status = 'unpaid'
               and status in ('checked_in','completed','needs_review') and lower(slot) >= f and lower(slot) < t),
    'close', (select jsonb_build_object('counted', counted_cents, 'expected', expected_cents, 'note', note, 'at', closed_at)
              from public.daily_closes where club_id = p_club and day = p_day),
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'counted', counted_cents, 'expected', expected_cents) order by day desc), '[]')
               from (select * from public.daily_closes where club_id = p_club order by day desc limit 14) r)));
end $$;

create or replace function public.record_daily_close(p_club uuid, p_day date, p_counted_cents int, p_note text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare exp int;
begin
  perform public._require_owner();
  if p_counted_cents is null or p_counted_cents < 0 then raise exception 'amount_bad'; end if;
  exp := (public.daily_close_report(p_club, p_day)->>'expected_cash')::int;
  insert into public.daily_closes (club_id, day, expected_cents, counted_cents, note, closed_by)
  values (p_club, p_day, exp, p_counted_cents, left(coalesce(p_note, ''), 300), auth.uid())
  on conflict (club_id, day) do update set expected_cents = excluded.expected_cents, counted_cents = excluded.counted_cents,
    note = excluded.note, closed_by = excluded.closed_by, closed_at = now();
  perform public._audit(p_club, 'till_close', null, jsonb_build_object('day', p_day, 'counted', p_counted_cents, 'expected', exp));
  return jsonb_build_object('expected', exp, 'counted', p_counted_cents);
end $$;

-- ───────── sign-in: email only; name + phone asked when booking ─────────
create or replace function public.ensure_profile(p_club uuid, p_name text, p_phone text default null, p_consent boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare uid uuid := auth.uid(); em text := lower(auth.jwt()->>'email'); cid uuid;
        nm text := nullif(trim(p_name), ''); ph text := public._ph_mobile(p_phone); cur public.contacts;
begin
  if uid is null or em is null then raise exception 'sign_in_required'; end if;
  if nullif(trim(coalesce(p_phone, '')), '') is not null and ph is null then raise exception 'phone_bad'; end if;
  select contact_id into cid from public.profiles where id = uid;
  if cid is null then
    select id into cid from public.contacts where club_id = p_club and lower(email) = em;
  end if;
  if cid is not null then select * into cur from public.contacts where id = cid; end if;
  if cur.consent_at is null and not p_consent then raise exception 'consent_required'; end if;

  if cid is null then
    insert into public.contacts (club_id, name, email, phone, verified_at, consent_at)
    values (p_club, coalesce(nm, ''), em, ph, now(), now()) returning id into cid;
  else
    update public.contacts set verified_at = coalesce(verified_at, now()), consent_at = coalesce(consent_at, now()),
           name = coalesce(nm, name), phone = coalesce(ph, phone)
    where id = cid;
  end if;
  insert into public.profiles (id, contact_id) values (uid, cid) on conflict (id) do nothing;
  return public.me();
end $$;

-- confirm_booking (from 000009) + players need a name and mobile on file first
create or replace function public.confirm_booking(p_booking uuid)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact(); b public.bookings; cfg jsonb; v_dp int; v_until timestamptz; bc public.contacts;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or (b.contact_id is distinct from c.id and not public._is_staff()) then raise exception 'not_yours'; end if;
  if b.status in ('confirmed','awaiting_dp') then return public._booking_json(b.id); end if;
  if b.status <> 'held' then raise exception 'hold_expired'; end if;
  if b.contact_id is null then raise exception 'sign_in_required'; end if;
  select * into bc from public.contacts where id = b.contact_id;
  if coalesce(trim(bc.name), '') = '' or bc.phone is null then raise exception 'details_required'; end if;
  cfg := public._cfg(b.club_id);
  v_dp := public._dp_due(b.club_id, b.contact_id, b.slot);
  if v_dp > 0 then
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

-- ───────── duplicate people ─────────
create or replace function public.search_contacts(p_club uuid, p_q text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_staff();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone,
            'is_member', public._is_member(c), 'member_until', c.member_until, 'member_ref', c.member_ref,
            'strikes', public._strikes(c.id, c.club_id), 'verified', c.verified_at is not null,
            'bookings', (select count(*) from public.bookings b where b.contact_id = c.id and b.status not in ('held','expired')),
            'accounts', (select count(*) from public.profiles p where p.contact_id = c.id),
            -- other people with the same mobile number: probably the same person with a second email
            'same_phone', (select coalesce(jsonb_agg(o.id), '[]') from public.contacts o
                           where o.club_id = c.club_id and o.id <> c.id and c.phone is not null and o.phone = c.phone)) order by c.name, c.created_at), '[]')
          from (select * from public.contacts
                where club_id = p_club and (coalesce(trim(p_q), '') = '' or name ilike '%' || trim(p_q) || '%'
                  or email ilike '%' || trim(p_q) || '%' or phone ilike '%' || regexp_replace(trim(p_q), '\D', '', 'g') || '%'
                  and regexp_replace(trim(p_q), '\D', '', 'g') <> '')
                order by (member_type = 'member') desc, name limit 80) c);
end $$;

-- Fold p_drop into p_keep: bookings, sign-ins and messages move over; membership and consent carry the best of both.
create or replace function public.merge_contacts(p_keep uuid, p_drop uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare k public.contacts; d public.contacts; n int;
begin
  perform public._require_staff();
  if p_keep = p_drop then raise exception 'same_person'; end if;
  select * into k from public.contacts where id = p_keep for update;
  select * into d from public.contacts where id = p_drop for update;
  if k.id is null or d.id is null or k.club_id <> d.club_id then raise exception 'not_found'; end if;
  update public.bookings set contact_id = k.id where contact_id = d.id;
  get diagnostics n = row_count;
  update public.profiles set contact_id = k.id where contact_id = d.id;
  update public.notifications set contact_id = k.id where contact_id = d.id;
  update public.contacts set
    name = coalesce(nullif(k.name, ''), d.name), phone = coalesce(k.phone, d.phone), email = coalesce(k.email, d.email),
    verified_at = least(k.verified_at, d.verified_at), consent_at = least(k.consent_at, d.consent_at),
    member_type = case when public._is_member(k) or public._is_member(d) then 'member' else k.member_type end,
    member_until = case when k.member_until is null or d.member_until is null then coalesce(k.member_until, d.member_until)
                        else greatest(k.member_until, d.member_until) end,
    promo_opt_in = k.promo_opt_in or d.promo_opt_in, banned_until = greatest(k.banned_until, d.banned_until)
  where id = k.id;
  delete from public.contacts where id = d.id;
  perform public._audit(k.club_id, 'merge', k.id, jsonb_build_object('from', coalesce(d.email, d.name), 'bookings', n));
  return jsonb_build_object('ok', true, 'moved', n);
end $$;

-- ───────── grants ─────────
revoke all on function public._money(uuid, timestamptz, timestamptz), public._day_start(uuid, date),
  public._is_owner(), public._require_owner() from public, anon, authenticated;
revoke all on function public.check_in(uuid, boolean, text), public.finance_overview(uuid, date, date), public.money_ledger(uuid, date, date),
  public.list_expenses(uuid, date, date), public.save_expense(uuid, date, text, text, int, text, uuid), public.delete_expense(uuid),
  public.list_equipment(uuid), public.save_equipment(uuid, uuid, text, int, int, date, int, uuid, date), public.delete_equipment(uuid),
  public.daily_close_report(uuid, date), public.record_daily_close(uuid, date, int, text), public.merge_contacts(uuid, uuid)
  from public, anon;
grant execute on function public.check_in(uuid, boolean, text), public.finance_overview(uuid, date, date), public.money_ledger(uuid, date, date),
  public.list_expenses(uuid, date, date), public.save_expense(uuid, date, text, text, int, text, uuid), public.delete_expense(uuid),
  public.list_equipment(uuid), public.save_equipment(uuid, uuid, text, int, int, date, int, uuid, date), public.delete_equipment(uuid),
  public.daily_close_report(uuid, date), public.record_daily_close(uuid, date, int, text), public.merge_contacts(uuid, uuid)
  to authenticated;
