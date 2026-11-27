-- Demo only: down payment switched on with a placeholder GCash number (re-run on every open; keeps edits).
update public.clubs set config = config || '{"dp_enabled": true, "dp_gcash_name": "Tira Pickleball", "dp_gcash_number": "0917 000 0000"}'::jsonb
where config->>'dp_enabled' is null;
