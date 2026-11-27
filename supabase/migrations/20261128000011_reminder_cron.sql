-- Supabase only (pg_cron). Queue game and refund-deadline reminders every 5 minutes.
select cron.schedule('tira-reminders', '*/5 * * * *', $$select public.queue_reminders()$$);
