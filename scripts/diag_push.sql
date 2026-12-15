select
  (select count(*) from pg_available_extensions where name = 'pg_net') as pg_net_available,
  (select count(*) from pg_extension where extname = 'pg_net') as pg_net_installed,
  (select string_agg(tgname, ', ') from pg_trigger where tgrelid = 'public.messages'::regclass and not tgisinternal) as message_triggers,
  (select count(*) from public.ntfy_topics) as ntfy_rows,
  (select string_agg(user_id::text || '=' || topic, ' | ') from public.ntfy_topics) as ntfy_list
