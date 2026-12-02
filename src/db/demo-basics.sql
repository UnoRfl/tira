-- Demo only: something to sell, a package, a membership price, a promo code and a few after-game ratings.
do $$
declare club uuid := '00000000-0000-4000-8000-000000000001'; b record; i int := 0;
  notes text[] := array['Courts were clean, great lights.', '', 'Net on court 2 sags a bit.', '', 'Love the online booking!', '', ''];
begin
  if exists (select 1 from public.products where club_id = club) then return; end if;
  insert into public.products (club_id, name, kind, price_cents, stock) values
    (club, 'Ball tube (3)', 'shop', 45000, 18), (club, 'Water', 'shop', 3000, 40), (club, 'Sports drink', 'shop', 6000, 24),
    (club, 'Paddle rental', 'rental', 10000, null), (club, 'Towel', 'rental', 5000, null);
  insert into public.packages (club_id, name, hours, price_cents, valid_days) values
    (club, '10 hours', 10, 400000, 90), (club, '20 hours', 20, 750000, 180);
  update public.clubs set config = config || '{"membership_month_cents": 150000}' where id = club;
  insert into public.discount_codes (club_id, code, kind, value, ends_on, max_uses, uses, note)
  values (club, 'WELCOME10', 'percent', 10, null, 100, 7, 'First game'), (club, 'BARKADA', 'amount', 5000, null, null, 3, '');
  for b in select id, contact_id, upper(slot) e from public.bookings
           where club_id = club and status in ('checked_in','completed') and upper(slot) < now() order by upper(slot) desc limit 28 loop
    i := i + 1;
    insert into public.feedback (booking_id, club_id, contact_id, stars, comment, at)
    values (b.id, club, b.contact_id, case when i % 9 = 0 then 3 when i % 4 = 0 then 4 else 5 end, notes[1 + i % 7], b.e + interval '3 hours')
    on conflict do nothing;
  end loop;
end $$;
