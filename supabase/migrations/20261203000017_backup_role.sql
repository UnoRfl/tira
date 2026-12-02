-- Read-only login for the headless PC's nightly backup + site check.
-- It can read everything (pg_read_all_data, BYPASSRLS so pg_dump sees every row)
-- and call report_health; it cannot write, change or delete anything else.
-- The password is set straight from the headless PC as a SCRAM hash (never in this repo).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'tira_backup') then
    create role tira_backup nologin bypassrls;
  end if;
end $$;
grant pg_read_all_data to tira_backup;
grant execute on function public.report_health(text, boolean, text) to tira_backup;
