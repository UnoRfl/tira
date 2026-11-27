-- Club settings from the owner's answers (2026-11-28). Data, not schema: run once live, and on every demo open.
-- Fee = full court price (₱500/h) by GCash/Maya for peak, 2-hour and no-show bookings; refundable up to 48 h before.
-- Whole hours only (1 or 2 h, on the hour). No membership yet (member window = public window).
-- Peak = evenings (midday heat is the dead time). Hours = same as TPN: 10:00–21:00 daily.
update public.clubs set config = config || '{
  "slot_minutes": [60, 120], "start_granularity_min": 60,
  "dp_per_hour_cents": 50000, "dp_min_minutes": 120, "dp_refund_min": 2880,
  "pre_verify_hold_min": 5, "member_window_days": 3,
  "prime_time": [{"days":[1,2,3,4,5],"from":"17:00","to":"21:00"},{"days":[0,6],"from":"16:00","to":"21:00"}],
  "reminder_min": 180, "reminder_skip_min": 360, "refund_reminder_min": 720,
  "address": "KM 19, 316 Real St., Talon Uno, Las Piñas City",
  "maps_url": "https://www.google.com/maps/search/?api=1&query=14.44262,120.99757"
}'::jsonb
where id = '00000000-0000-4000-8000-000000000001' and coalesce(config->>'start_granularity_min', '') <> '60';
update public.opening_hours set opens = '10:00', closes = '21:00'
where club_id = '00000000-0000-4000-8000-000000000001' and opens <> '10:00';

-- Map pin: across Alabang-Zapote Rd from Shell, behind the old Tyo Paeng Nyo spot.
-- 2026-11-28 later: reservation fee is 50% (₱250 per hour), and bookings open 10 days out (today + 9).
update public.clubs set config = config || '{"dp_per_hour_cents": 25000, "public_window_days": 9, "member_window_days": 9,
  "maps_url": "https://www.google.com/maps/search/?api=1&query=14.441979,120.996923"}'::jsonb
where id = '00000000-0000-4000-8000-000000000001';
