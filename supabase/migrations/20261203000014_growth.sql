-- 000014 (2026-12-03): owners' Growth view — the traction numbers (occupancy, players, retention, funnel).
-- Read-only, owners only. Re-runnable: the demo runs it on every open.
--
-- A "game" = a booking that was played (checked_in, completed, needs_review). Player counts use contacts,
-- so walk-ins booked without a name count as games but not as players.

create or replace function public.growth_overview(p_club uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare tz text := public._tz(p_club);
        today date := (now() at time zone public._tz(p_club))::date;
        m0 date := (date_trunc('month', now() at time zone public._tz(p_club)) - interval '11 months')::date;
        f timestamp := p_from::timestamp; t timestamp := (p_to + 1)::timestamp;
        ncourts int := (select count(*) from public.courts where club_id = p_club and active);
begin
  perform public._require_owner();
  return (with
    played as materialized (
      select b.contact_id, lower(b.slot) at time zone tz lt, extract(epoch from upper(b.slot) - lower(b.slot)) / 3600.0 hrs, b.source
      from public.bookings b where b.club_id = p_club and b.status in ('checked_in','completed','needs_review')),
    firsts as materialized (select contact_id, min(lt) first_at from played where contact_id is not null group by 1),
    -- every booking that got past the hold, by the game's local time
    real as materialized (
      select b.status, b.source, lower(b.slot) at time zone tz lt from public.bookings b
      where b.club_id = p_club and b.status not in ('held','expired')),
    months as (select generate_series(m0, date_trunc('month', now() at time zone tz)::date, interval '1 month')::date m),
    open_by_month as (
      select date_trunc('month', d)::date m, sum(extract(epoch from (oh.closes - oh.opens)) / 3600) * ncourts h
      from generate_series(m0, today, interval '1 day') d
      join public.opening_hours oh on oh.club_id = p_club and oh.weekday = extract(dow from d)::int group by 1),
    cohorts as (select date_trunc('month', first_at)::date m, contact_id from firsts where first_at >= (m0 + interval '6 months'))
  select jsonb_build_object(
    'months', (select coalesce(jsonb_agg(x order by x->>'m'), '[]') from (
      select jsonb_build_object(
        'm', to_char(mo.m, 'YYYY-MM'),
        'open_hours', coalesce(round((select h from open_by_month o where o.m = mo.m)::numeric, 1), 0),
        'played_hours', coalesce(round((select sum(hrs) from played p where date_trunc('month', p.lt)::date = mo.m)::numeric, 1), 0),
        'games', (select count(*) from played p where date_trunc('month', p.lt)::date = mo.m),
        'online', (select count(*) from played p where date_trunc('month', p.lt)::date = mo.m and p.source = 'online'),
        'players', (select count(distinct contact_id) from played p where date_trunc('month', p.lt)::date = mo.m),
        'new_players', (select count(*) from firsts fi where date_trunc('month', fi.first_at)::date = mo.m),
        'bookings', (select count(*) from real r where date_trunc('month', r.lt)::date = mo.m),
        'no_shows', (select count(*) from real r where date_trunc('month', r.lt)::date = mo.m and r.status = 'no_show'),
        'cancels', (select count(*) from real r where date_trunc('month', r.lt)::date = mo.m and r.status = 'cancelled'),
        'signups', (select count(*) from public.contacts c where c.club_id = p_club and date_trunc('month', c.created_at at time zone tz)::date = mo.m)
      ) x from months mo) s),
    -- of the people whose first game was in month m, how many played again 1, 2, 3 months later
    'cohorts', (select coalesce(jsonb_agg(x order by x->>'m'), '[]') from (
      select jsonb_build_object('m', to_char(c.m, 'YYYY-MM'), 'size', count(*),
        'r', (select jsonb_agg(case when (c.m + make_interval(months => k))::date > today then null else
                (select count(distinct p.contact_id) from played p join cohorts c2 on c2.contact_id = p.contact_id and c2.m = c.m
                 where date_trunc('month', p.lt)::date = (c.m + make_interval(months => k))::date) end order by k)
              from generate_series(1, 3) k)) x
      from cohorts c group by c.m) s),
    'range', (select jsonb_build_object(
        -- every booking started in the range, and how it ended
        'started', count(*),
        'confirmed', count(*) filter (where b.status not in ('held','expired')),
        'played', count(*) filter (where b.status in ('checked_in','completed','needs_review')),
        'cancelled', count(*) filter (where b.status = 'cancelled'),
        'no_show', count(*) filter (where b.status = 'no_show'),
        'expired', count(*) filter (where b.status = 'expired'),
        'lead', jsonb_build_object(
          'same_day', count(*) filter (where b.status not in ('held','expired') and lower(b.slot) - b.created_at < interval '24 hours'),
          'd1_2', count(*) filter (where b.status not in ('held','expired') and lower(b.slot) - b.created_at >= interval '24 hours' and lower(b.slot) - b.created_at < interval '72 hours'),
          'd3_6', count(*) filter (where b.status not in ('held','expired') and lower(b.slot) - b.created_at >= interval '72 hours' and lower(b.slot) - b.created_at < interval '168 hours'),
          'd7', count(*) filter (where b.status not in ('held','expired') and lower(b.slot) - b.created_at >= interval '168 hours')))
      from public.bookings b where b.club_id = p_club and b.source = 'online'
        and b.created_at at time zone tz >= f and b.created_at at time zone tz < t),
    'players', (select jsonb_build_object(
        'active', count(*), 'repeat', count(*) filter (where n >= 2),
        'avg_games', coalesce(round(avg(n), 1), 0),
        'new', (select count(*) from firsts where first_at >= f and first_at < t),
        -- first game in the range (and 30+ days ago): came back within 30 days?
        'back30_base', (select count(*) from firsts fi where fi.first_at >= f and fi.first_at < t and fi.first_at < (now() at time zone tz) - interval '30 days'),
        'back30', (select count(*) from firsts fi where fi.first_at >= f and fi.first_at < t and fi.first_at < (now() at time zone tz) - interval '30 days'
                     and exists (select 1 from played p where p.contact_id = fi.contact_id and p.lt > fi.first_at and p.lt <= fi.first_at + interval '30 days')),
        'lifetime', (select count(*) from firsts),
        'lifetime_games', (select count(*) from played))
      from (select contact_id, count(*) n from played where contact_id is not null and lt >= f and lt < t group by 1) z)
  ));
end $$;

revoke all on function public.growth_overview(uuid, date, date) from public, anon;
grant execute on function public.growth_overview(uuid, date, date) to authenticated;
