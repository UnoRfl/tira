-- Demo only: ~14 months of played, paid games plus some costs and gear, so the owners' Money tab has something to show.
-- Runs on every open; does nothing once demo expenses exist.
do $$
declare club uuid := '00000000-0000-4000-8000-000000000001';
        tz text := 'Asia/Manila'; d date; h int; ct record; n int := 0; ppl uuid[]; who uuid; st timestamptz; dur int; m text; src text;
begin
  if exists (select 1 from public.expenses where club_id = club) then return; end if;
  select array_agg(id) into ppl from public.contacts where club_id = club and email like '%@example.com';
  for d in select generate_series((now() at time zone tz)::date - 420, (now() at time zone tz)::date - 1, interval '1 day')::date loop
    for ct in select id, sort from public.courts where club_id = club and active loop
      for h in 10..20 loop
        -- busier evenings and weekends, a slow start that grows month by month
        if random() < (case when h >= 17 then .55 when h between 12 and 15 then .12 else .28 end)
                      * (case when extract(dow from d) in (0, 6) then 1.35 else 1 end)
                      * (0.45 + 0.55 * (1 - ((now() at time zone tz)::date - d) / 420.0)) then
          dur := case when random() < .3 and h < 20 then 120 else 60 end;
          st := (d + make_time(h, 0, 0)) at time zone tz;
          if exists (select 1 from public.bookings where court_id = ct.id and slot && tstzrange(st, st + make_interval(mins => dur))) then continue; end if;
          who := case when random() < .55 then ppl[1 + floor(random() * array_length(ppl, 1))::int] else null end;
          src := case when who is null then 'desk' else 'online' end;
          m := case when random() < .62 then 'cash' when random() < .8 then 'gcash' else 'maya' end;
          n := n + 1;
          insert into public.bookings (ref_code, club_id, contact_id, device_hash, court_id, slot, status, price_cents, currency, client_request_id, source,
                                       paid_status, paid_at, paid_method, created_at)
          values ('M' || lpad(n::text, 5, '0'), club, who, case when who is null then 'demo-walkin' end, ct.id, tstzrange(st, st + make_interval(mins => dur)),
                  case when random() < .03 then 'no_show' else 'completed' end, 500 * dur / 60 * 100, 'PHP', gen_random_uuid(), src,
                  'paid_desk', st + make_interval(mins => dur), m, st - interval '2 days');
        end if;
      end loop;
    end loop;
  end loop;
  update public.bookings set paid_status = 'unpaid', paid_at = null, paid_method = null where club_id = club and status = 'no_show' and ref_code like 'M%';
  -- monthly bills + odd costs
  for d in select generate_series(date_trunc('month', now() at time zone tz)::date - interval '13 months', (now() at time zone tz)::date, interval '1 month')::date loop
    insert into public.expenses (club_id, spent_on, category, label, amount_cents, method) values
      (club, d + 4, 'utilities', 'Meralco', (650000 + floor(random() * 250000))::int, 'bank'),
      (club, d + 6, 'utilities', 'Water', (60000 + floor(random() * 30000))::int, 'cash'),
      (club, d + 14, 'staff', 'Desk + court help', 1600000, 'cash'),
      (club, d + 9, 'supplies', 'Balls', (180000 + floor(random() * 90000))::int, 'gcash');
    if random() < .35 then insert into public.expenses (club_id, spent_on, category, label, amount_cents, method) values (club, d + 20, 'repairs', 'Light fixtures', (250000 + floor(random() * 400000))::int, 'cash'); end if;
  end loop;
  delete from public.expenses where club_id = club and spent_on > (now() at time zone tz)::date;
  insert into public.equipment (club_id, name, qty, cost_cents, bought_on, life_months, court_id) values
    (club, 'Tournament nets', 2, 3600000, (now() at time zone tz)::date - 400, 36, null),
    (club, 'Rental paddles', 12, 1440000, (now() at time zone tz)::date - 300, 12, null),
    (club, 'Court LED lights', 8, 9600000, (now() at time zone tz)::date - 410, 60, null),
    (club, 'Ball machine', 1, 4500000, (now() at time zone tz)::date - 120, 36, null),
    (club, 'Windscreens', 4, 1200000, (now() at time zone tz)::date - 380, 12, null);
end $$;
