-- 000015 (2026-12-03): the club basics + owner monitoring.
-- Re-runnable: the demo runs it on every open.
--
--  · sales: shop + rentals + prepaid hour packages + memberships, all money in (products, packages, package_balances)
--  · discount codes on bookings (percent or peso off, dates, max uses)
--  · receipts: numbered, emailed when money is taken (acknowledgement, not a BIR official receipt)
--  · staff: owners invite by email; staff open/close a cash shift; alert when the count is off
--  · waitlist: players wait for a taken slot and get told when it frees
--  · repeating bookings: desk books the same slot every week, skipping clashes
--  · ratings: after a game, a 1–5 star link; owners see the average
--  · money changes: owners see who did what to money
--  · alerts + weekly/monthly reports to owners and report emails (sent by the Edge Function, with the Excel file)
--  · health: the headless PC reports backups + site checks; stale or failing → alert

-- ───────── notifications can go to a plain address (report emails), not only a contact ─────────
alter table public.notifications add column if not exists to_email text;

create or replace function public.claim_notifications(p_key text, p_limit int default 20) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  if not public._notify_key_ok(p_key) then raise exception 'bad_key' using errcode = '42501'; end if;
  update public.notifications n set sent_at = now(),
         last_error = case when coalesce(n2.to_email, c.email) is null then 'no_email' else 'stale' end
  from public.notifications n2 left join public.contacts c on c.id = n2.contact_id
  where n.id = n2.id and n.sent_at is null and (coalesce(n2.to_email, c.email) is null or n.created_at < now() - interval '1 day');

  with pick as (
    select id from public.notifications
    where sent_at is null and attempts < 5 and (claimed_at is null or claimed_at < now() - interval '5 minutes')
    order by id limit least(greatest(coalesce(p_limit, 20), 1), 50)
    for update skip locked
  ), upd as (
    update public.notifications n set claimed_at = now(), attempts = n.attempts + 1
    from pick where n.id = pick.id
    returning n.id, n.kind, n.payload, n.contact_id, n.club_id, n.to_email
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'kind', u.kind, 'payload', u.payload, 'club_id', u.club_id,
           'email', coalesce(u.to_email, c.email), 'name', c.name, 'phone', c.phone, 'club', cl.name, 'timezone', cl.timezone) order by u.id), '[]')
    into out
  from upd u left join public.contacts c on c.id = u.contact_id join public.clubs cl on cl.id = u.club_id;
  return out;
end $$;

-- owners (+ report emails for reports); dedupe by payload key within p_every
create or replace function public._notify_owners(p_club uuid, p_kind text, p_payload jsonb, p_with_report_emails boolean default false)
returns int language plpgsql volatile set search_path = public, pg_temp as $$
declare n int := 0; em text;
begin
  insert into public.notifications (club_id, contact_id, kind, payload)
  select p_club, c.id, p_kind, p_payload from public.profiles p join public.contacts c on c.id = p.contact_id
  where p.role = 'owner' and c.club_id = p_club and c.email is not null;
  get diagnostics n = row_count;
  if p_with_report_emails then
    for em in select distinct lower(trim(x)) from jsonb_array_elements_text(coalesce(public._cfg(p_club)->'report_emails', '[]')) x
              where trim(x) like '%@%.%'
                and lower(trim(x)) not in (select lower(c.email) from public.profiles p join public.contacts c on c.id = p.contact_id
                                           where p.role = 'owner' and c.club_id = p_club and c.email is not null) loop
      insert into public.notifications (club_id, to_email, kind, payload) values (p_club, em, p_kind, p_payload);
      n := n + 1;
    end loop;
  end if;
  return n;
end $$;

create or replace function public._alert(p_club uuid, p_key text, p_title text, p_body text, p_every interval default interval '1 day')
returns boolean language plpgsql volatile set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.notifications where club_id = p_club and kind = 'alert' and payload->>'key' = p_key
             and created_at > now() - p_every) then return false; end if;
  perform public._notify_owners(p_club, 'alert', jsonb_build_object('key', p_key, 'title', p_title, 'body', p_body));
  insert into public.audit_log (club_id, actor, action, detail) values (p_club, null, 'alert', jsonb_build_object('key', p_key, 'title', p_title));
  return true;
end $$;

-- report_data: the Edge Function reads owner numbers with the notify key. Inside it, owner checks pass.
create or replace function public._is_owner() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(current_setting('tira.trusted', true), '') = '1'
      or exists (select 1 from public.profiles where id = auth.uid() and role = 'owner')
$$;

-- ───────── catalog: shop + rentals, hour packages ─────────
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs(id),
  name        text not null,
  kind        text not null default 'shop' check (kind in ('shop','rental')),
  price_cents int  not null check (price_cents >= 0),
  stock       int,                                   -- null = not counted (rentals, drinks you don't track)
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create table if not exists public.packages (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs(id),
  name        text not null,
  hours       numeric(6,1) not null check (hours > 0),
  price_cents int  not null check (price_cents >= 0),
  valid_days  int  not null default 90 check (valid_days > 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create table if not exists public.sales (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs(id),
  kind         text not null check (kind in ('shop','rental','package','membership')),
  product_id   uuid references public.products(id),
  package_id   uuid references public.packages(id),
  contact_id   uuid references public.contacts(id),
  label        text not null,
  qty          int  not null default 1 check (qty > 0),
  amount_cents int  not null check (amount_cents >= 0),
  method       text not null default 'cash' check (method in ('cash','gcash','maya','bank','card','other')),
  sold_by      uuid,
  sold_at      timestamptz not null default now(),
  voided_at    timestamptz
);
create index if not exists sales_club_at on public.sales (club_id, sold_at);
create table if not exists public.package_balances (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs(id),
  sale_id     uuid not null references public.sales(id),
  contact_id  uuid not null references public.contacts(id),
  name        text not null,
  hours_total numeric(6,1) not null,
  hours_left  numeric(6,1) not null check (hours_left >= 0),
  expires_on  date not null
);

-- ───────── discount codes ─────────
create table if not exists public.discount_codes (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs(id),
  code       text not null,
  kind       text not null check (kind in ('percent','amount')),
  value      int  not null check (value > 0),         -- percent (1–100) or centavos off
  starts_on  date,
  ends_on    date,
  max_uses   int,
  uses       int  not null default 0,
  active     boolean not null default true,
  note       text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists discount_codes_code on public.discount_codes (club_id, upper(code));

-- ───────── bookings: payments by whom, packages, codes, series, ratings ─────────
alter table public.bookings add column if not exists paid_by uuid;
alter table public.bookings add column if not exists list_cents int;
alter table public.bookings add column if not exists discount_id uuid references public.discount_codes(id);
alter table public.bookings add column if not exists package_balance_id uuid references public.package_balances(id);
alter table public.bookings add column if not exists series_id uuid;
alter table public.bookings add column if not exists feedback_token text;
alter table public.bookings drop constraint if exists bookings_paid_method_check;
alter table public.bookings add constraint bookings_paid_method_check
  check (paid_method is null or paid_method in ('cash','gcash','maya','bank','card','other','package'));
create index if not exists bookings_series on public.bookings (series_id) where series_id is not null;

-- ───────── receipts ─────────
create table if not exists public.receipts (
  id           uuid primary key default gen_random_uuid(),
  club_id      uuid not null references public.clubs(id),
  no           int  not null,
  booking_id   uuid references public.bookings(id),
  sale_id      uuid references public.sales(id),
  contact_id   uuid references public.contacts(id),
  label        text not null,
  amount_cents int  not null,
  method       text not null,
  at           timestamptz not null default now(),
  unique (club_id, no)
);

-- ───────── staff + shifts ─────────
create table if not exists public.staff_invites (
  club_id    uuid not null references public.clubs(id),
  email      text not null,
  role       text not null check (role in ('staff','owner')),
  invited_by uuid,
  at         timestamptz not null default now(),
  primary key (club_id, email)
);
create table if not exists public.shifts (
  id             uuid primary key default gen_random_uuid(),
  club_id        uuid not null references public.clubs(id),
  staff_id       uuid not null,
  opened_at      timestamptz not null default now(),
  opening_cents  int  not null default 0 check (opening_cents >= 0),
  closed_at      timestamptz,
  counted_cents  int,
  expected_cents int,
  note           text not null default ''
);
create unique index if not exists shifts_one_open on public.shifts (club_id, staff_id) where closed_at is null;

-- ───────── waitlist, ratings, health ─────────
create table if not exists public.waitlist (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs(id),
  contact_id  uuid not null references public.contacts(id),
  court_id    uuid references public.courts(id),        -- null = any court
  slot        tstzrange not null,
  created_at  timestamptz not null default now(),
  notified_at timestamptz,
  left_at     timestamptz
);
create index if not exists waitlist_open on public.waitlist (club_id, lower(slot)) where notified_at is null and left_at is null;
create table if not exists public.feedback (
  booking_id uuid primary key references public.bookings(id),
  club_id    uuid not null references public.clubs(id),
  contact_id uuid references public.contacts(id),
  stars      int  not null check (stars between 1 and 5),
  comment    text not null default '',
  at         timestamptz not null default now()
);
create table if not exists public.health_checks (
  id     bigint generated always as identity primary key,
  club_id uuid not null references public.clubs(id),
  name   text not null,
  ok     boolean not null,
  detail text not null default '',
  at     timestamptz not null default now()
);
create index if not exists health_name_at on public.health_checks (club_id, name, at desc);

alter table public.products         enable row level security;
alter table public.packages         enable row level security;
alter table public.sales            enable row level security;
alter table public.package_balances enable row level security;
alter table public.discount_codes   enable row level security;
alter table public.receipts         enable row level security;
alter table public.staff_invites    enable row level security;
alter table public.shifts           enable row level security;
alter table public.waitlist         enable row level security;
alter table public.feedback         enable row level security;
alter table public.health_checks    enable row level security;
revoke all on public.products, public.packages, public.sales, public.package_balances, public.discount_codes, public.receipts,
  public.staff_invites, public.shifts, public.waitlist, public.feedback, public.health_checks from anon, authenticated;

-- ───────── booking json: + list price, code, series ─────────
create or replace function public._booking_json(p_id uuid, p_with_contact boolean default false) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', b.id, 'ref_code', b.ref_code, 'status', b.status,
    'court_id', b.court_id, 'court_name', ct.name,
    'start', lower(b.slot), 'end', upper(b.slot),
    'price_cents', b.price_cents, 'currency', b.currency, 'paid_status', b.paid_status,
    'list_cents', b.list_cents, 'discount_code', (select code from public.discount_codes d where d.id = b.discount_id),
    'paid_method', b.paid_method, 'series_id', b.series_id,
    'source', b.source, 'cancel_reason', b.cancel_reason,
    'hold_expires_at', (select cb.hold_expires_at from public.court_blocks cb
                        where cb.ref_id = b.id and cb.kind = 'booking' and cb.status = 'held' limit 1),
    'dp_cents', case when b.status = 'held' then least(b.price_cents, public._dp_due(b.club_id, b.contact_id, b.slot)) else b.dp_cents end,
    'dp_status', b.dp_status, 'dp_ref', b.dp_ref, 'dp_at', b.dp_at,
    'pay_to', case when b.status = 'awaiting_dp' then (select jsonb_build_object('name', x->>'dp_gcash_name',
                'number', x->>'dp_gcash_number', 'qr', x->>'dp_qr') from (select public._cfg(b.club_id) x) q) end
  ) || case when p_with_contact then jsonb_build_object(
    'contact_id', c.id, 'name', c.name, 'email', c.email, 'phone', c.phone,
    'is_member', coalesce(public._is_member(c), false),
    'strikes', case when c.id is null then 0 else public._strikes(c.id, b.club_id) end,
    'package_hours', (select coalesce(sum(hours_left), 0) from public.package_balances pb
                      where pb.contact_id = c.id and pb.hours_left > 0 and pb.expires_on >= (now() at time zone public._tz(b.club_id))::date))
  else '{}'::jsonb end
  from public.bookings b
  join public.courts ct on ct.id = b.court_id
  left join public.contacts c on c.id = b.contact_id
  where b.id = p_id
$$;

-- ───────── money: + sales; court time paid from a package is not new money ─────────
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
    and coalesce(b.paid_method, '') <> 'package'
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
  select s.sold_at, 'sale', s.amount_cents, s.method, null, null, null, 'desk', null, null, c.name,
         s.kind || ': ' || s.label || case when s.qty > 1 then ' ×' || s.qty else '' end
  from public.sales s left join public.contacts c on c.id = s.contact_id
  where s.club_id = p_club and s.voided_at is null and s.amount_cents > 0 and s.sold_at >= p_from and s.sold_at < p_to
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

-- ───────── receipts + who took the money (triggers, so every payment path is covered) ─────────
create or replace function public._receipt(p_club uuid, p_booking uuid, p_sale uuid, p_contact uuid, p_label text, p_cents int, p_method text)
returns void language plpgsql volatile set search_path = public, pg_temp as $$
declare v_no int; em text;
begin
  if p_cents <= 0 then return; end if;
  perform pg_advisory_xact_lock(hashtext('tira_receipt_' || p_club));
  select coalesce(max(no), 0) + 1 into v_no from public.receipts where club_id = p_club;
  insert into public.receipts (club_id, no, booking_id, sale_id, contact_id, label, amount_cents, method)
  values (p_club, v_no, p_booking, p_sale, p_contact, p_label, p_cents, p_method);
  select email into em from public.contacts where id = p_contact;
  if em is not null then
    insert into public.notifications (club_id, contact_id, booking_id, kind, payload)
    values (p_club, p_contact, p_booking, 'receipt',
            jsonb_build_object('receipt_no', 'TR-' || lpad(v_no::text, 6, '0'), 'label', p_label, 'amount_cents', p_cents, 'method', p_method, 'at', now())
            || case when p_booking is not null then public._booking_json(p_booking) else '{}'::jsonb end);
  end if;
end $$;

create or replace function public._booking_money_trg() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.paid_at is not null and old.paid_at is null then
    new.paid_by := coalesce(new.paid_by, auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists booking_money on public.bookings;
create trigger booking_money before update on public.bookings for each row execute function public._booking_money_trg();

create or replace function public._booking_receipt_trg() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare rest int;
begin
  if new.dp_status = 'verified' and old.dp_status is distinct from 'verified' and new.dp_cents > 0 then
    perform public._receipt(new.club_id, new.id, null, new.contact_id, 'Reservation fee', new.dp_cents, 'gcash');
  end if;
  if new.paid_at is not null and old.paid_at is null and coalesce(new.paid_method, '') <> 'package' then
    rest := new.price_cents - case when new.dp_status in ('verified','forfeited') then new.dp_cents else 0 end;
    perform public._receipt(new.club_id, new.id, null, new.contact_id, 'Court fee', rest, coalesce(new.paid_method, 'cash'));
  end if;
  return null;
end $$;
drop trigger if exists booking_receipt on public.bookings;
create trigger booking_receipt after update on public.bookings for each row execute function public._booking_receipt_trg();

-- check_in (from 000013) + pay with a package: takes the hours from the oldest package that still covers them
create or replace function public.check_in(p_booking uuid, p_paid boolean default false, p_method text default 'cash') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings; m text := coalesce(nullif(lower(trim(p_method)), ''), 'cash'); hrs numeric; pb public.package_balances;
begin
  perform public._require_staff();
  if m not in ('cash','gcash','maya','bank','card','other','package') then raise exception 'bad_method'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'not_found'; end if;
  if b.status not in ('confirmed','needs_review','checked_in') then raise exception 'cannot_check_in'; end if;
  if p_paid and b.paid_status = 'unpaid' and m = 'package' then
    if b.contact_id is null then raise exception 'no_package'; end if;
    hrs := round((extract(epoch from upper(b.slot) - lower(b.slot)) / 3600)::numeric, 1);
    select * into pb from public.package_balances
    where contact_id = b.contact_id and hours_left >= hrs and expires_on >= (now() at time zone public._tz(b.club_id))::date
    order by expires_on, id limit 1 for update;
    if pb.id is null then raise exception 'no_package'; end if;
    update public.package_balances set hours_left = hours_left - hrs where id = pb.id;
    update public.bookings set package_balance_id = pb.id where id = b.id;
  end if;
  update public.bookings set status = 'checked_in',
         paid_at = case when p_paid and paid_status = 'unpaid' then now() else paid_at end,
         paid_method = case when p_paid and paid_status = 'unpaid' then m else paid_method end,
         paid_status = case when p_paid and paid_status = 'unpaid' then 'paid_desk' else paid_status end
  where id = b.id;
  perform public._audit(b.club_id, 'check_in', b.id, jsonb_build_object('paid', p_paid, 'method', case when p_paid then m end,
    'cents', case when p_paid and b.paid_status = 'unpaid' then b.price_cents end));
  return public._booking_json(b.id, true);
end $$;

-- ───────── sales ─────────
create or replace function public.list_catalog(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_staff();
  return jsonb_build_object(
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind, 'price_cents', price_cents,
                  'stock', stock, 'active', active) order by active desc, kind, name), '[]') from public.products where club_id = p_club),
    'packages', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'hours', hours, 'price_cents', price_cents,
                  'valid_days', valid_days, 'active', active) order by active desc, hours), '[]') from public.packages where club_id = p_club),
    'membership', jsonb_build_object('month_cents', coalesce((public._cfg(p_club)->>'membership_month_cents')::int, 0)));
end $$;

create or replace function public.save_product(p_club uuid, p_id uuid, p_name text, p_kind text, p_price_cents int, p_stock int, p_active boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid := p_id;
begin
  perform public._require_owner();
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'name_required'; end if;
  if coalesce(p_price_cents, -1) < 0 then raise exception 'amount_bad'; end if;
  if v is null then
    insert into public.products (club_id, name, kind, price_cents, stock, active) values (p_club, trim(p_name), coalesce(p_kind, 'shop'), p_price_cents, p_stock, coalesce(p_active, true)) returning id into v;
  else
    update public.products set name = trim(p_name), kind = coalesce(p_kind, kind), price_cents = p_price_cents, stock = p_stock, active = coalesce(p_active, true)
    where id = v and club_id = p_club;
    if not found then raise exception 'not_found'; end if;
  end if;
  perform public._audit(p_club, 'product', v, jsonb_build_object('name', p_name, 'cents', p_price_cents, 'stock', p_stock));
  return jsonb_build_object('id', v);
end $$;

create or replace function public.save_package(p_club uuid, p_id uuid, p_name text, p_hours numeric, p_price_cents int, p_valid_days int, p_active boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid := p_id;
begin
  perform public._require_owner();
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'name_required'; end if;
  if coalesce(p_hours, 0) <= 0 or coalesce(p_price_cents, -1) < 0 then raise exception 'amount_bad'; end if;
  if v is null then
    insert into public.packages (club_id, name, hours, price_cents, valid_days, active)
    values (p_club, trim(p_name), p_hours, p_price_cents, greatest(coalesce(p_valid_days, 90), 1), coalesce(p_active, true)) returning id into v;
  else
    update public.packages set name = trim(p_name), hours = p_hours, price_cents = p_price_cents, valid_days = greatest(coalesce(p_valid_days, 90), 1),
           active = coalesce(p_active, true) where id = v and club_id = p_club;
    if not found then raise exception 'not_found'; end if;
  end if;
  perform public._audit(p_club, 'package', v, jsonb_build_object('name', p_name, 'cents', p_price_cents, 'hours', p_hours));
  return jsonb_build_object('id', v);
end $$;

create or replace function public.set_membership_price(p_club uuid, p_month_cents int) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  update public.clubs set config = config || jsonb_build_object('membership_month_cents', greatest(coalesce(p_month_cents, 0), 0)) where id = p_club;
  perform public._audit(p_club, 'membership_price', null, jsonb_build_object('cents', p_month_cents));
  return jsonb_build_object('ok', true);
end $$;

-- One call for every kind of sale. p_ref = product id, package id, or months (membership) as text.
create or replace function public.record_sale(p_club uuid, p_kind text, p_ref text, p_qty int, p_contact uuid, p_method text, p_amount_cents int default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid; pr public.products; pk public.packages; c public.contacts; amt int; lbl text; q int := greatest(coalesce(p_qty, 1), 1);
        m text := coalesce(nullif(lower(trim(p_method)), ''), 'cash'); months int; today date := (now() at time zone public._tz(p_club))::date;
begin
  perform public._require_staff();
  if m not in ('cash','gcash','maya','bank','card','other') then raise exception 'bad_method'; end if;
  if p_contact is not null then
    select * into c from public.contacts where id = p_contact and club_id = p_club;
    if c.id is null then raise exception 'not_found'; end if;
  end if;
  if p_kind in ('shop','rental') then
    select * into pr from public.products where id = p_ref::uuid and club_id = p_club and active for update;
    if pr.id is null then raise exception 'not_found'; end if;
    if pr.stock is not null and pr.stock < q then raise exception 'out_of_stock'; end if;
    amt := coalesce(p_amount_cents, pr.price_cents * q); lbl := pr.name;
    if pr.stock is not null then update public.products set stock = stock - q where id = pr.id; end if;
    insert into public.sales (club_id, kind, product_id, contact_id, label, qty, amount_cents, method, sold_by)
    values (p_club, pr.kind, pr.id, p_contact, lbl, q, amt, m, auth.uid()) returning id into v;
  elsif p_kind = 'package' then
    if c.id is null then raise exception 'contact_required'; end if;
    select * into pk from public.packages where id = p_ref::uuid and club_id = p_club and active;
    if pk.id is null then raise exception 'not_found'; end if;
    amt := coalesce(p_amount_cents, pk.price_cents); lbl := pk.name;
    insert into public.sales (club_id, kind, package_id, contact_id, label, qty, amount_cents, method, sold_by)
    values (p_club, 'package', pk.id, c.id, lbl, 1, amt, m, auth.uid()) returning id into v;
    insert into public.package_balances (club_id, sale_id, contact_id, name, hours_total, hours_left, expires_on)
    values (p_club, v, c.id, pk.name, pk.hours, pk.hours, today + pk.valid_days);
  elsif p_kind = 'membership' then
    if c.id is null then raise exception 'contact_required'; end if;
    months := greatest(coalesce(nullif(p_ref, '')::int, 1), 1);
    amt := coalesce(p_amount_cents, coalesce((public._cfg(p_club)->>'membership_month_cents')::int, 0) * months);
    lbl := 'Membership, ' || months || case when months = 1 then ' month' else ' months' end;
    insert into public.sales (club_id, kind, contact_id, label, qty, amount_cents, method, sold_by)
    values (p_club, 'membership', c.id, lbl, months, amt, m, auth.uid()) returning id into v;
    update public.contacts set member_type = 'member',
           member_until = (greatest(coalesce(member_until, today), today) + make_interval(months => months))::date
    where id = c.id;
  else
    raise exception 'bad_kind';
  end if;
  perform public._audit(p_club, 'sale', v, jsonb_build_object('kind', p_kind, 'label', lbl, 'cents', amt, 'method', m, 'qty', q));
  perform public._receipt(p_club, null, v, p_contact, lbl || case when q > 1 and p_kind <> 'membership' then ' ×' || q else '' end, amt, m);
  return jsonb_build_object('id', v, 'amount_cents', amt, 'label', lbl);
end $$;

create or replace function public.void_sale(p_sale uuid, p_reason text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.sales;
begin
  perform public._require_owner();
  update public.sales set voided_at = now() where id = p_sale and voided_at is null returning * into s;
  if s.id is null then raise exception 'not_found'; end if;
  if s.product_id is not null then update public.products set stock = stock + s.qty where id = s.product_id and stock is not null; end if;
  if s.kind = 'package' then update public.package_balances set hours_left = 0 where sale_id = s.id; end if;
  perform public._audit(s.club_id, 'sale_voided', s.id, jsonb_build_object('label', s.label, 'cents', s.amount_cents, 'reason', p_reason));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.list_sales(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_staff();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'label', s.label, 'qty', s.qty, 'amount_cents', s.amount_cents,
            'method', s.method, 'at', s.sold_at, 'who', c.name, 'by', coalesce(nullif(sc.name, ''), sc.email), 'voided', s.voided_at is not null)
            order by s.sold_at desc), '[]')
          from public.sales s left join public.contacts c on c.id = s.contact_id
          left join public.profiles p on p.id = s.sold_by left join public.contacts sc on sc.id = p.contact_id
          where s.club_id = p_club and s.sold_at >= public._day_start(p_club, p_from) and s.sold_at < public._day_start(p_club, p_to + 1)
            and (public._is_owner() or s.sold_by = auth.uid()));
end $$;

create or replace function public.contact_wallet(p_contact uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.contacts;
begin
  select * into c from public.contacts where id = p_contact;
  if c.id is null then raise exception 'not_found'; end if;
  if not public._is_staff() and c.id is distinct from (public._my_contact()).id then raise exception 'not_yours'; end if;
  return jsonb_build_object(
    'member_until', c.member_until, 'is_member', public._is_member(c),
    'packages', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'hours_total', hours_total, 'hours_left', hours_left, 'expires_on', expires_on)
                 order by expires_on), '[]') from public.package_balances
                 where contact_id = c.id and hours_left > 0 and expires_on >= (now() at time zone public._tz(c.club_id))::date));
end $$;

-- ───────── discount codes ─────────
create or replace function public.save_discount(p_club uuid, p_id uuid, p_code text, p_kind text, p_value int, p_starts date, p_ends date,
                                                p_max_uses int, p_active boolean default true, p_note text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid := p_id; cd text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
begin
  perform public._require_owner();
  if cd !~ '^[A-Z0-9_-]{3,20}$' then raise exception 'code_bad'; end if;
  if p_kind not in ('percent','amount') or coalesce(p_value, 0) <= 0 or (p_kind = 'percent' and p_value > 100) then raise exception 'amount_bad'; end if;
  if exists (select 1 from public.discount_codes where club_id = p_club and upper(code) = cd and id is distinct from v) then raise exception 'code_used'; end if;
  if v is null then
    insert into public.discount_codes (club_id, code, kind, value, starts_on, ends_on, max_uses, active, note)
    values (p_club, cd, p_kind, p_value, p_starts, p_ends, p_max_uses, coalesce(p_active, true), coalesce(p_note, '')) returning id into v;
  else
    update public.discount_codes set code = cd, kind = p_kind, value = p_value, starts_on = p_starts, ends_on = p_ends, max_uses = p_max_uses,
           active = coalesce(p_active, true), note = coalesce(p_note, '') where id = v and club_id = p_club;
    if not found then raise exception 'not_found'; end if;
  end if;
  perform public._audit(p_club, 'discount', v, jsonb_build_object('code', cd, 'kind', p_kind, 'value', p_value));
  return jsonb_build_object('id', v);
end $$;

create or replace function public.list_discounts(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  return (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'kind', d.kind, 'value', d.value, 'starts_on', d.starts_on,
            'ends_on', d.ends_on, 'max_uses', d.max_uses, 'uses', d.uses, 'active', d.active, 'note', d.note,
            'given_cents', (select coalesce(sum(b.list_cents - b.price_cents), 0) from public.bookings b
                            where b.discount_id = d.id and b.status not in ('held','expired','cancelled')))
            order by d.active desc, d.created_at desc), '[]')
          from public.discount_codes d where d.club_id = p_club);
end $$;

-- The player (or desk) types a code while the booking is held; price drops right away.
create or replace function public.apply_code(p_booking uuid, p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings; d public.discount_codes; c public.contacts := public._my_contact();
        today date; list int; off int; cd text := upper(trim(coalesce(p_code, '')));
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or (b.contact_id is distinct from c.id and not public._is_staff()) then raise exception 'not_yours'; end if;
  if b.status not in ('held','confirmed') or b.paid_status <> 'unpaid' and b.paid_status <> 'free' or coalesce(b.dp_status, 'none') not in ('none') then
    raise exception 'code_too_late';
  end if;
  list := coalesce(b.list_cents, b.price_cents);
  if cd = '' then  -- remove the code
    update public.bookings set price_cents = list, list_cents = null, discount_id = null,
           paid_status = case when status = 'confirmed' then 'unpaid' else paid_status end where id = b.id;
    return public._booking_json(b.id);
  end if;
  today := (now() at time zone public._tz(b.club_id))::date;
  select * into d from public.discount_codes where club_id = b.club_id and upper(code) = cd;
  if d.id is null or not d.active or (d.starts_on is not null and today < d.starts_on) or (d.ends_on is not null and today > d.ends_on)
     or (d.max_uses is not null and d.uses >= d.max_uses and d.id is distinct from b.discount_id) then
    raise exception 'code_bad';
  end if;
  off := case when d.kind = 'percent' then round(list * d.value / 100.0)::int else least(d.value, list) end;
  update public.bookings set list_cents = list, price_cents = list - off, discount_id = d.id,
         paid_status = case when status = 'confirmed' and list - off = 0 then 'free' else paid_status end
  where id = b.id;
  if b.status = 'confirmed' and b.discount_id is distinct from d.id then update public.discount_codes set uses = uses + 1 where id = d.id; end if;
  perform public._audit(b.club_id, 'code_applied', b.id, jsonb_build_object('code', d.code, 'off', off));
  return public._booking_json(b.id);
end $$;

-- confirm_booking (from 000013) + the fee never exceeds a discounted price; a code counts as used on confirm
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
  v_dp := least(b.price_cents, public._dp_due(b.club_id, b.contact_id, b.slot));
  if b.discount_id is not null then update public.discount_codes set uses = uses + 1 where id = b.discount_id; end if;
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

-- ───────── staff ─────────
create or replace function public.list_staff(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  return jsonb_build_object(
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'role', p.role, 'name', c.name, 'email', c.email,
               'open_shift', (select jsonb_build_object('id', s.id, 'opened_at', s.opened_at) from public.shifts s where s.staff_id = p.id and s.closed_at is null))
               order by p.role desc, c.name), '[]')
              from public.profiles p join public.contacts c on c.id = p.contact_id where c.club_id = p_club and p.role in ('staff','owner')),
    'invites', (select coalesce(jsonb_agg(jsonb_build_object('email', email, 'role', role, 'at', at) order by at desc), '[]')
                from public.staff_invites where club_id = p_club),
    'shifts', (select coalesce(jsonb_agg(x order by x->>'opened_at' desc), '[]') from (
                 select jsonb_build_object('id', s.id, 'who', coalesce(nullif(c.name, ''), c.email), 'opened_at', s.opened_at, 'closed_at', s.closed_at,
                   'opening', s.opening_cents, 'expected', s.expected_cents, 'counted', s.counted_cents, 'note', s.note) x
                 from public.shifts s left join public.profiles p on p.id = s.staff_id left join public.contacts c on c.id = p.contact_id
                 where s.club_id = p_club order by s.opened_at desc limit 60) z));
end $$;

-- Give someone desk (or owner) access by email. If they haven't signed in yet, it applies on first sign-in.
create or replace function public.set_staff(p_club uuid, p_email text, p_role text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare em text := lower(trim(coalesce(p_email, ''))); pid uuid;
begin
  perform public._require_owner();
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_bad'; end if;
  if p_role not in ('player','staff','owner') then raise exception 'bad_role'; end if;
  select p.id into pid from public.profiles p join public.contacts c on c.id = p.contact_id where c.club_id = p_club and lower(c.email) = em;
  if pid = auth.uid() and p_role <> 'owner' then raise exception 'cannot_demote_self'; end if;
  if pid is not null then
    update public.profiles set role = p_role where id = pid;
    delete from public.staff_invites where club_id = p_club and email = em;
  elsif p_role = 'player' then
    delete from public.staff_invites where club_id = p_club and email = em;
  else
    insert into public.staff_invites (club_id, email, role, invited_by) values (p_club, em, p_role, auth.uid())
    on conflict (club_id, email) do update set role = excluded.role, invited_by = excluded.invited_by, at = now();
  end if;
  perform public._audit(p_club, 'staff_role', pid, jsonb_build_object('email', em, 'role', p_role, 'pending', pid is null));
  return jsonb_build_object('ok', true, 'pending', pid is null);
end $$;

create or replace function public._staff_invite_trg() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare inv public.staff_invites;
begin
  select i.* into inv from public.staff_invites i join public.contacts c on c.id = new.contact_id and c.club_id = i.club_id
  where i.email = lower((select email from auth.users where id = new.id)) limit 1;
  if inv.email is not null then
    update public.profiles set role = inv.role where id = new.id;
    delete from public.staff_invites where club_id = inv.club_id and email = inv.email;
  end if;
  return null;
end $$;
drop trigger if exists staff_invite on public.profiles;
create trigger staff_invite after insert on public.profiles for each row execute function public._staff_invite_trg();

-- cash this person took in [p_from, p_to): desk court payments + their sales
create or replace function public._cash_by(p_club uuid, p_staff uuid, p_from timestamptz, p_to timestamptz) returns int
language sql stable set search_path = public, pg_temp as $$
  select (coalesce((select sum(b.price_cents - case when b.dp_status in ('verified','forfeited') then b.dp_cents else 0 end)
                    from public.bookings b where b.club_id = p_club and b.paid_by = p_staff and b.paid_method = 'cash'
                      and b.paid_at >= p_from and b.paid_at < p_to), 0)
        + coalesce((select sum(s.amount_cents) from public.sales s where s.club_id = p_club and s.sold_by = p_staff and s.method = 'cash'
                      and s.voided_at is null and s.sold_at >= p_from and s.sold_at < p_to), 0))::int
$$;

create or replace function public.my_shift(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.shifts;
begin
  perform public._require_staff();
  select * into s from public.shifts where club_id = p_club and staff_id = auth.uid() and closed_at is null;
  if s.id is null then return null; end if;
  return jsonb_build_object('id', s.id, 'opened_at', s.opened_at, 'opening', s.opening_cents,
    'cash_in', public._cash_by(p_club, auth.uid(), s.opened_at, now() + interval '1 second'),
    'expected', s.opening_cents + public._cash_by(p_club, auth.uid(), s.opened_at, now() + interval '1 second'));
end $$;

create or replace function public.open_shift(p_club uuid, p_opening_cents int) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  perform public._require_staff();
  if exists (select 1 from public.shifts where club_id = p_club and staff_id = auth.uid() and closed_at is null) then raise exception 'shift_open'; end if;
  insert into public.shifts (club_id, staff_id, opening_cents) values (p_club, auth.uid(), greatest(coalesce(p_opening_cents, 0), 0)) returning id into v;
  perform public._audit(p_club, 'shift_open', v, jsonb_build_object('opening', p_opening_cents));
  return public.my_shift(p_club);
end $$;

create or replace function public.close_shift(p_club uuid, p_counted_cents int, p_note text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.shifts; exp int; diff int; who text; lim int := coalesce((public._cfg(p_club)->>'alert_till_cents')::int, 20000);
begin
  perform public._require_staff();
  if p_counted_cents is null or p_counted_cents < 0 then raise exception 'amount_bad'; end if;
  select * into s from public.shifts where club_id = p_club and staff_id = auth.uid() and closed_at is null for update;
  if s.id is null then raise exception 'no_shift'; end if;
  exp := s.opening_cents + public._cash_by(p_club, auth.uid(), s.opened_at, now() + interval '1 second');
  update public.shifts set closed_at = now(), counted_cents = p_counted_cents, expected_cents = exp, note = left(coalesce(p_note, ''), 300) where id = s.id;
  diff := p_counted_cents - exp;
  perform public._audit(p_club, 'shift_close', s.id, jsonb_build_object('counted', p_counted_cents, 'expected', exp, 'diff', diff));
  if abs(diff) >= lim and lim > 0 then
    select coalesce(nullif(c.name, ''), c.email) into who from public.profiles p join public.contacts c on c.id = p.contact_id where p.id = auth.uid();
    perform public._alert(p_club, 'shift_' || s.id, 'Cash count is ' || case when diff < 0 then 'short' else 'over' end || ' by ₱' || to_char(abs(diff) / 100.0, 'FM999,999,990.00'),
      coalesce(who, 'Staff') || ' closed a shift: expected ₱' || to_char(exp / 100.0, 'FM999,999,990.00') || ', counted ₱' || to_char(p_counted_cents / 100.0, 'FM999,999,990.00')
      || case when coalesce(p_note, '') <> '' then '. Note: ' || p_note else '' end || '.', interval '1 minute');
  end if;
  return jsonb_build_object('expected', exp, 'counted', p_counted_cents, 'diff', diff);
end $$;

-- record_daily_close (from 000013) + alert when the drawer is off
create or replace function public.record_daily_close(p_club uuid, p_day date, p_counted_cents int, p_note text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare exp int; lim int := coalesce((public._cfg(p_club)->>'alert_till_cents')::int, 20000);
begin
  perform public._require_owner();
  if p_counted_cents is null or p_counted_cents < 0 then raise exception 'amount_bad'; end if;
  exp := (public.daily_close_report(p_club, p_day)->>'expected_cash')::int;
  insert into public.daily_closes (club_id, day, expected_cents, counted_cents, note, closed_by)
  values (p_club, p_day, exp, p_counted_cents, left(coalesce(p_note, ''), 300), auth.uid())
  on conflict (club_id, day) do update set expected_cents = excluded.expected_cents, counted_cents = excluded.counted_cents,
    note = excluded.note, closed_by = excluded.closed_by, closed_at = now();
  perform public._audit(p_club, 'till_close', null, jsonb_build_object('day', p_day, 'counted', p_counted_cents, 'expected', exp));
  if lim > 0 and abs(p_counted_cents - exp) >= lim then
    perform public._alert(p_club, 'till_' || p_day, 'Daily close is ' || case when p_counted_cents < exp then 'short' else 'over' end
      || ' by ₱' || to_char(abs(p_counted_cents - exp) / 100.0, 'FM999,999,990.00'),
      'Expected ₱' || to_char(exp / 100.0, 'FM999,999,990.00') || ' in cash on ' || to_char(p_day, 'Mon DD') || ', counted ₱' || to_char(p_counted_cents / 100.0, 'FM999,999,990.00') || '.',
      interval '1 minute');
  end if;
  return jsonb_build_object('expected', exp, 'counted', p_counted_cents);
end $$;

-- ───────── waitlist ─────────
create or replace function public.join_waitlist(p_club uuid, p_court uuid, p_start timestamptz, p_minutes int) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare c public.contacts := public._my_contact(); v uuid; s tstzrange;
begin
  if c.id is null then raise exception 'sign_in_required'; end if;
  if p_start <= now() then raise exception 'slot_past'; end if;
  if coalesce(p_minutes, 0) not between 30 and 240 then raise exception 'bad_length'; end if;
  s := tstzrange(p_start, p_start + make_interval(mins => p_minutes));
  if (select count(*) from public.waitlist where contact_id = c.id and notified_at is null and left_at is null and lower(slot) > now()) >= 5 then
    raise exception 'waitlist_full';
  end if;
  select id into v from public.waitlist where contact_id = c.id and slot = s and court_id is not distinct from p_court and left_at is null and notified_at is null;
  if v is null then
    insert into public.waitlist (club_id, contact_id, court_id, slot) values (p_club, c.id, p_court, s) returning id into v;
    perform public._audit(p_club, 'waitlist_join', v, jsonb_build_object('start', p_start, 'minutes', p_minutes));
  end if;
  return jsonb_build_object('id', v);
end $$;

create or replace function public.leave_waitlist(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  update public.waitlist set left_at = now() where id = p_id and contact_id = (public._my_contact()).id and left_at is null;
  return jsonb_build_object('ok', found);
end $$;

create or replace function public.my_waitlist() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'start', lower(w.slot), 'end', upper(w.slot), 'court_name', ct.name,
           'notified', w.notified_at is not null) order by lower(w.slot)), '[]')
  from public.waitlist w left join public.courts ct on ct.id = w.court_id
  where w.contact_id = (public._my_contact()).id and w.left_at is null and lower(w.slot) > now()
$$;

-- a court block was released: tell everyone waiting for a slot that is now free (each entry once)
create or replace function public._waitlist_trg() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare w record; free_court uuid;
begin
  if not (new.status = 'released' and old.status in ('held','active')) or upper(new.slot) <= now() then return null; end if;
  for w in select * from public.waitlist where club_id = new.club_id and notified_at is null and left_at is null
             and lower(slot) > now() and slot && new.slot and (court_id is null or court_id = new.court_id)
           order by created_at for update skip locked loop
    select ct.id into free_court from public.courts ct
    where ct.club_id = w.club_id and ct.active and (w.court_id is null or ct.id = w.court_id)
      and not exists (select 1 from public.court_blocks cb where cb.court_id = ct.id and cb.status in ('held','active') and cb.slot && w.slot)
    order by (ct.id = new.court_id) desc, ct.sort limit 1;
    continue when free_court is null;
    update public.waitlist set notified_at = now() where id = w.id;
    insert into public.notifications (club_id, contact_id, kind, payload)
    values (w.club_id, w.contact_id, 'waitlist_open', jsonb_build_object('start', lower(w.slot), 'end', upper(w.slot),
            'court_name', (select name from public.courts where id = free_court), 'ref_code', '', 'price_cents', 0));
  end loop;
  return null;
end $$;
drop trigger if exists waitlist_release on public.court_blocks;
create trigger waitlist_release after update of status on public.court_blocks for each row execute function public._waitlist_trg();

-- ───────── repeating bookings (desk) ─────────
create or replace function public.plan_series(p_court uuid, p_start timestamptz, p_minutes int, p_weeks int) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_club uuid := (select club_id from public.courts where id = p_court); k int; s timestamptz; out jsonb := '[]'; why text;
begin
  perform public._require_staff();
  if v_club is null then raise exception 'bad_court'; end if;
  if coalesce(p_weeks, 0) not between 2 and 26 then raise exception 'bad_weeks'; end if;
  for k in 0 .. p_weeks - 1 loop
    s := p_start + make_interval(days => 7 * k);
    why := null;
    begin
      perform public._check_slot(v_club, p_court, s, p_minutes, true);
    exception when others then why := sqlerrm; end;
    if why is null and exists (select 1 from public.court_blocks cb where cb.court_id = p_court and cb.status in ('held','active')
                               and (cb.hold_expires_at is null or cb.hold_expires_at > now())
                               and cb.slot && tstzrange(s, s + make_interval(mins => p_minutes))) then
      why := 'taken';
    end if;
    out := out || jsonb_build_object('start', s, 'end', s + make_interval(mins => p_minutes), 'ok', why is null, 'why', why);
  end loop;
  return out;
end $$;

create or replace function public.create_series(p_court uuid, p_start timestamptz, p_minutes int, p_weeks int,
                                                p_name text, p_phone text, p_email text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare plan jsonb := public.plan_series(p_court, p_start, p_minutes, p_weeks); x jsonb; sid uuid := gen_random_uuid(); bj jsonb;
        made int := 0; skipped int := 0; v_club uuid := (select club_id from public.courts where id = p_court);
begin
  for x in select * from jsonb_array_elements(plan) loop
    if not (x->>'ok')::boolean then skipped := skipped + 1; continue; end if;
    bj := public.walk_in(p_court, (x->>'start')::timestamptz, p_minutes, p_name, p_phone, p_email, gen_random_uuid());
    update public.bookings set series_id = sid where id = (bj->>'id')::uuid;
    made := made + 1;
  end loop;
  if made = 0 then raise exception 'nothing_free'; end if;
  perform public._audit(v_club, 'series', sid, jsonb_build_object('made', made, 'skipped', skipped, 'name', p_name, 'weeks', p_weeks));
  return jsonb_build_object('series_id', sid, 'made', made, 'skipped', skipped);
end $$;

create or replace function public.cancel_series(p_series uuid, p_reason text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  perform public._require_staff();
  for r in select id from public.bookings where series_id = p_series and status = 'confirmed' and lower(slot) > now() loop
    perform public.cancel_booking(r.id, coalesce(nullif(p_reason, ''), 'Repeating booking stopped'));
    n := n + 1;
  end loop;
  return jsonb_build_object('cancelled', n);
end $$;

-- ───────── ratings ─────────
create or replace function public.feedback_info(p_token text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('ref_code', b.ref_code, 'court_name', ct.name, 'start', lower(b.slot), 'end', upper(b.slot),
           'done', exists (select 1 from public.feedback f where f.booking_id = b.id),
           'stars', (select stars from public.feedback f where f.booking_id = b.id))
  from public.bookings b join public.courts ct on ct.id = b.court_id
  where b.feedback_token = p_token and length(coalesce(p_token, '')) >= 20
$$;

create or replace function public.submit_feedback(p_token text, p_stars int, p_comment text default '') returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare b public.bookings;
begin
  if length(coalesce(p_token, '')) < 20 then raise exception 'not_found'; end if;
  select * into b from public.bookings where feedback_token = p_token;
  if b.id is null then raise exception 'not_found'; end if;
  if coalesce(p_stars, 0) not between 1 and 5 then raise exception 'stars_bad'; end if;
  insert into public.feedback (booking_id, club_id, contact_id, stars, comment)
  values (b.id, b.club_id, b.contact_id, p_stars, left(trim(coalesce(p_comment, '')), 1000))
  on conflict (booking_id) do update set stars = excluded.stars, comment = excluded.comment, at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.feedback_summary(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  return (select jsonb_build_object(
    'count', count(*), 'avg', coalesce(round(avg(f.stars), 2), 0),
    'by_star', (select coalesce(jsonb_object_agg(s, n), '{}') from (select stars s, count(*) n from public.feedback
                where club_id = p_club and at >= public._day_start(p_club, p_from) and at < public._day_start(p_club, p_to + 1) group by 1) z),
    'recent', (select coalesce(jsonb_agg(x order by x->>'at' desc), '[]') from (
                 select jsonb_build_object('stars', f2.stars, 'comment', f2.comment, 'at', f2.at, 'who', c.name, 'ref_code', b.ref_code) x
                 from public.feedback f2 join public.bookings b on b.id = f2.booking_id left join public.contacts c on c.id = f2.contact_id
                 where f2.club_id = p_club and f2.at >= public._day_start(p_club, p_from) and f2.at < public._day_start(p_club, p_to + 1)
                 order by (f2.comment <> '') desc, f2.at desc limit 12) z))
    from public.feedback f where f.club_id = p_club and f.at >= public._day_start(p_club, p_from) and f.at < public._day_start(p_club, p_to + 1));
end $$;

-- after a game: ask for a rating once (1–24 h after it ends), only people with an email
create or replace function public.queue_followups() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  for r in select b.id from public.bookings b join public.contacts c on c.id = b.contact_id
           where b.status in ('checked_in','completed') and c.email is not null
             and upper(b.slot) < now() - interval '1 hour' and upper(b.slot) > now() - interval '24 hours'
             and coalesce((public._cfg(b.club_id)->>'ask_rating')::boolean, true)
             and not exists (select 1 from public.notifications n where n.booking_id = b.id and n.kind = 'rate') loop
    update public.bookings set feedback_token = coalesce(feedback_token, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
    where id = r.id;
    perform public._notify(r.id, 'rate', jsonb_build_object('token', (select feedback_token from public.bookings where id = r.id)));
    n := n + 1;
  end loop;
  return jsonb_build_object('rate', n);
end $$;

-- ───────── owners: money changes ─────────
create or replace function public.money_changes(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public._require_owner();
  return (select coalesce(jsonb_agg(x order by (x->>'at') desc), '[]') from (
    select jsonb_build_object('id', a.id, 'at', a.at, 'action', a.action, 'detail', a.detail,
      'actor', case when a.actor is null then 'Tira' else coalesce(nullif(ac.name, ''), ac.email, 'Staff') end,
      'ref_code', b.ref_code, 'who', bc.name) x
    from public.audit_log a
    left join public.profiles pr on pr.id = a.actor left join public.contacts ac on ac.id = pr.contact_id
    left join public.bookings b on b.id = a.ref left join public.contacts bc on bc.id = b.contact_id
    where a.club_id = p_club and a.at >= public._day_start(p_club, p_from) and a.at < public._day_start(p_club, p_to + 1)
      and (a.action in ('expense','expense_deleted','equipment','equipment_deleted','till_close','sale','sale_voided','dp_verified','dp_rejected',
                        'dp_refunded','dp_settled','shift_open','shift_close','product','package','discount','code_applied','membership_price',
                        'staff_role','report_emails','alert','merge')
           or (a.action = 'check_in' and coalesce((a.detail->>'paid')::boolean, false)))
    order by a.at desc limit 1000) s);
end $$;

-- ───────── reports + alerts settings ─────────
create or replace function public.report_settings(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare cfg jsonb := public._cfg(p_club);
begin
  perform public._require_owner();
  return jsonb_build_object('report_emails', coalesce(cfg->'report_emails', '[]'), 'alert_till_cents', coalesce((cfg->>'alert_till_cents')::int, 20000),
    'health', (select coalesce(jsonb_object_agg(name, jsonb_build_object('ok', ok, 'at', at, 'detail', detail)), '{}') from (
                 select distinct on (name) name, ok, at, detail from public.health_checks where club_id = p_club order by name, at desc) h),
    'last_ok_backup', (select max(at) from public.health_checks where club_id = p_club and name = 'backup' and ok));
end $$;

create or replace function public.set_report_settings(p_club uuid, p_emails text[], p_alert_till_cents int) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare clean jsonb;
begin
  perform public._require_owner();
  select coalesce(jsonb_agg(distinct lower(trim(e))), '[]') into clean from unnest(coalesce(p_emails, '{}')) e where trim(e) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$';
  if jsonb_array_length(clean) > 20 then raise exception 'too_many'; end if;
  update public.clubs set config = config || jsonb_build_object('report_emails', clean, 'alert_till_cents', greatest(coalesce(p_alert_till_cents, 20000), 0))
  where id = p_club;
  perform public._audit(p_club, 'report_emails', null, jsonb_build_object('emails', clean, 'alert_till_cents', p_alert_till_cents));
  return jsonb_build_object('report_emails', clean);
end $$;

-- Owners can send the report now (to themselves + report emails) from the Money tab.
create or replace function public.send_report_now(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform public._require_owner();
  if p_to < p_from or p_to - p_from > 400 then raise exception 'bad_range'; end if;
  n := public._notify_owners(p_club, 'report', jsonb_build_object('from', p_from, 'to', p_to, 'title', 'Tira report', 'period', 'manual-' || now()), true);
  perform public._audit(p_club, 'report_sent', null, jsonb_build_object('from', p_from, 'to', p_to, 'to_n', n));
  return jsonb_build_object('queued', n);
end $$;

-- Everything a report needs, read with the notify key (the Edge Function) — owner checks pass inside.
create or replace function public.report_data(p_key text, p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public._notify_key_ok(p_key) then raise exception 'bad_key' using errcode = '42501'; end if;
  perform set_config('tira.trusted', '1', true);
  return jsonb_build_object(
    'club', (select jsonb_build_object('name', name, 'timezone', timezone, 'currency', currency) from public.clubs where id = p_club),
    'from', p_from, 'to', p_to,
    'finance', public.finance_overview(p_club, p_from, p_to),
    'growth', public.growth_overview(p_club, p_from, p_to),
    'ledger', public.money_ledger(p_club, p_from, p_to),
    'feedback', public.feedback_summary(p_club, p_from, p_to));
end $$;

-- weekly (Mondays) + monthly (the 1st), 8 AM club time; queued once per period
create or replace function public.queue_reports() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare cl record; lt timestamp; d date; n int := 0; per text;
begin
  for cl in select id, timezone from public.clubs loop
    continue when not coalesce((public._cfg(cl.id)->>'reports_enabled')::boolean, true);
    lt := now() at time zone cl.timezone; d := lt::date;
    continue when extract(hour from lt) < 8;
    if extract(isodow from d) = 1 then
      per := 'week-' || to_char(d, 'IYYY-IW');
      if not exists (select 1 from public.notifications where club_id = cl.id and kind = 'report' and payload->>'period' = per) then
        n := n + public._notify_owners(cl.id, 'report', jsonb_build_object('from', d - 7, 'to', d - 1, 'title', 'Weekly report', 'period', per), true);
      end if;
    end if;
    if extract(day from d) = 1 then
      per := 'month-' || to_char(d - 1, 'YYYY-MM');
      if not exists (select 1 from public.notifications where club_id = cl.id and kind = 'report' and payload->>'period' = per) then
        n := n + public._notify_owners(cl.id, 'report', jsonb_build_object('from', date_trunc('month', d - 1)::date, 'to', d - 1,
          'title', 'Monthly report', 'period', per), true);
      end if;
    end if;
  end loop;
  return jsonb_build_object('queued', n);
end $$;

-- ───────── health: the headless PC reports in; owners get told when something is off ─────────
create or replace function public.report_health(p_name text, p_ok boolean, p_detail text default '') returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  insert into public.health_checks (club_id, name, ok, detail)
  select id, left(p_name, 40), p_ok, left(coalesce(p_detail, ''), 300) from public.clubs;
  delete from public.health_checks where at < now() - interval '60 days';
$$;

create or replace function public.check_alerts() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare cl record; last_ok timestamptz; last_site record; wk int; base numeric; n int := 0;
begin
  for cl in select id from public.clubs loop
    -- backups: none in 30 h (only once the PC has reported at least once)
    select max(at) into last_ok from public.health_checks where club_id = cl.id and name = 'backup' and ok;
    if exists (select 1 from public.health_checks where club_id = cl.id and name = 'backup')
       and (last_ok is null or last_ok < now() - interval '30 hours') then
      if public._alert(cl.id, 'backup_stale', 'Nightly backup did not finish',
        'The last good backup was ' || coalesce(to_char(last_ok at time zone public._tz(cl.id), 'Mon DD, HH12:MI AM'), 'never') ||
        '. Check the headless PC (task "Tira Backup (nightly)", C:\TiraBackup\backup.log).', interval '1 day') then n := n + 1; end if;
    end if;
    -- site: the last two checks failed, or the checker went quiet for 2 h
    select bool_or(ok) as any_ok, count(*) as k, max(at) as last into last_site
    from (select ok, at from public.health_checks where club_id = cl.id and name = 'site' order by at desc limit 2) z;
    if last_site.k = 2 and not last_site.any_ok then
      if public._alert(cl.id, 'site_down', 'Booking site is not loading',
        (select detail from public.health_checks where club_id = cl.id and name = 'site' order by at desc limit 1), interval '6 hours') then n := n + 1; end if;
    elsif last_site.last is not null and last_site.last < now() - interval '2 hours' then
      if public._alert(cl.id, 'monitor_quiet', 'The headless PC stopped checking in',
        'No site check since ' || to_char(last_site.last at time zone public._tz(cl.id), 'Mon DD, HH12:MI AM') || '. It may be off or offline, so backups may stop too.', interval '1 day') then n := n + 1; end if;
    end if;
    -- no-shows: last 7 days vs the 4 weeks before
    select count(*) into wk from public.bookings where club_id = cl.id and status = 'no_show' and lower(slot) > now() - interval '7 days';
    select count(*) / 4.0 into base from public.bookings where club_id = cl.id and status = 'no_show'
      and lower(slot) <= now() - interval '7 days' and lower(slot) > now() - interval '35 days';
    if wk >= 3 and wk >= 2 * greatest(base, 1) then
      if public._alert(cl.id, 'no_show_spike', 'No-shows jumped this week',
        wk || ' no-shows in the last 7 days, against about ' || round(base, 1) || ' a week before. Consider turning on the reservation fee for more slots.', interval '7 days') then n := n + 1; end if;
    end if;
  end loop;
  return jsonb_build_object('alerts', n);
end $$;

-- ───────── grants ─────────
revoke all on function public._notify_owners(uuid, text, jsonb, boolean), public._alert(uuid, text, text, text, interval),
  public._receipt(uuid, uuid, uuid, uuid, text, int, text), public._booking_money_trg(), public._booking_receipt_trg(),
  public._staff_invite_trg(), public._cash_by(uuid, uuid, timestamptz, timestamptz), public._waitlist_trg(),
  public.queue_followups(), public.queue_reports(), public.report_health(text, boolean, text), public.check_alerts()
  from public, anon, authenticated;
revoke all on function public.list_catalog(uuid), public.save_product(uuid, uuid, text, text, int, int, boolean),
  public.save_package(uuid, uuid, text, numeric, int, int, boolean), public.set_membership_price(uuid, int),
  public.record_sale(uuid, text, text, int, uuid, text, int), public.void_sale(uuid, text), public.list_sales(uuid, date, date),
  public.contact_wallet(uuid), public.save_discount(uuid, uuid, text, text, int, date, date, int, boolean, text), public.list_discounts(uuid),
  public.apply_code(uuid, text), public.list_staff(uuid), public.set_staff(uuid, text, text), public.my_shift(uuid), public.open_shift(uuid, int),
  public.close_shift(uuid, int, text), public.join_waitlist(uuid, uuid, timestamptz, int), public.leave_waitlist(uuid), public.my_waitlist(),
  public.plan_series(uuid, timestamptz, int, int), public.create_series(uuid, timestamptz, int, int, text, text, text), public.cancel_series(uuid, text),
  public.feedback_summary(uuid, date, date), public.money_changes(uuid, date, date), public.report_settings(uuid),
  public.set_report_settings(uuid, text[], int), public.send_report_now(uuid, date, date)
  from public, anon;
grant execute on function public.list_catalog(uuid), public.save_product(uuid, uuid, text, text, int, int, boolean),
  public.save_package(uuid, uuid, text, numeric, int, int, boolean), public.set_membership_price(uuid, int),
  public.record_sale(uuid, text, text, int, uuid, text, int), public.void_sale(uuid, text), public.list_sales(uuid, date, date),
  public.contact_wallet(uuid), public.save_discount(uuid, uuid, text, text, int, date, date, int, boolean, text), public.list_discounts(uuid),
  public.apply_code(uuid, text), public.list_staff(uuid), public.set_staff(uuid, text, text), public.my_shift(uuid), public.open_shift(uuid, int),
  public.close_shift(uuid, int, text), public.join_waitlist(uuid, uuid, timestamptz, int), public.leave_waitlist(uuid), public.my_waitlist(),
  public.plan_series(uuid, timestamptz, int, int), public.create_series(uuid, timestamptz, int, int, text, text, text), public.cancel_series(uuid, text),
  public.feedback_summary(uuid, date, date), public.money_changes(uuid, date, date), public.report_settings(uuid),
  public.set_report_settings(uuid, text[], int), public.send_report_now(uuid, date, date)
  to authenticated;
-- players rate without signing in (the token is the key); the Edge Function reads reports with the notify key
grant execute on function public.feedback_info(text), public.submit_feedback(text, int, text), public.report_data(text, uuid, date, date) to anon, authenticated;
grant execute on function public.check_in(uuid, boolean, text), public.confirm_booking(uuid), public.claim_notifications(text, int) to authenticated;
grant execute on function public.claim_notifications(text, int) to anon;
