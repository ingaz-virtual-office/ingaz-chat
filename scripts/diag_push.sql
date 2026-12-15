select 'hooks' as src, hook_name::text as k, jsonb_build_object('table', table_name, 'type', hook_type) as v
from supabase_functions.hooks
union all
select 'triggers', tgname, jsonb_build_object('def', pg_get_triggerdef(oid))
from pg_trigger where tgrelid = 'public.messages'::regclass and not tgisinternal
union all
select 'http_resp', id::text, jsonb_build_object('status', status_code, 'created', created, 'body', left(content, 400))
from net._http_response order by created desc limit 6;
