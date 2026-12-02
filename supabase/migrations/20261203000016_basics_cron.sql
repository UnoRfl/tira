-- Supabase only (pg_cron). Reports + rating requests hourly; alert checks every 15 minutes.
select cron.unschedule(jobid) from cron.job where jobname in ('tira-hourly', 'tira-alerts');
select cron.schedule('tira-hourly', '7 * * * *', $$select public.queue_reports(); select public.queue_followups();$$);
select cron.schedule('tira-alerts', '*/15 * * * *', $$select public.check_alerts()$$);
