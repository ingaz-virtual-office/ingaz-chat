select jsonb_build_object(
  'fn', (select left(pg_get_functiondef(p.oid), 1600) from pg_proc p where p.proname = 'push_on_message' limit 1),
  'resp', (select jsonb_agg(jsonb_build_object('id', id, 'status', status_code, 'body', left(content, 300), 'at', created)) from (select id, status_code, content, created from net._http_response order by created desc limit 4) x)
) as diag
