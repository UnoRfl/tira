-- Demo only: spread the demo's online games over a growing crowd of players (some regulars, many one-timers),
-- so the owners' Growth view has retention to show. Runs on every open; does nothing once done.
do $$
declare club uuid := '00000000-0000-4000-8000-000000000001';
        b record; seen uuid[] := '{}'; who uuid; n int := 0;
begin
  if exists (select 1 from public.contacts where club_id = club and email like 'player%@demo.test') then return; end if;
  for b in select id, slot, created_at from public.bookings
           where club_id = club and source = 'online' and ref_code like 'M%' order by lower(slot) loop
    if cardinality(seen) < 3 or random() < .28 then
      n := n + 1;
      insert into public.contacts (club_id, name, email, verified_at, consent_at, created_at)
      values (club, 'Player ' || n, 'player' || n || '@demo.test', b.created_at, b.created_at, b.created_at) returning id into who;
      seen := seen || who;
    else
      -- regulars: lean toward people who came recently
      who := seen[greatest(1, cardinality(seen) - floor(power(random(), 2.2) * cardinality(seen))::int)];
    end if;
    update public.bookings set contact_id = who where id = b.id;
  end loop;
end $$;
