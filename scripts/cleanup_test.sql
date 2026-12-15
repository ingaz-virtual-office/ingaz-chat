delete from public.messages where body = 'تحقق نهائي من نص الإشعار';
delete from public.messages where body like 'اختبار إشعارات 0.8.0%';
delete from public.ntfy_topics where topic like 'ingaz-%';
select (select count(*) from public.ntfy_topics) as topics_left,
       (select jsonb_agg(jsonb_build_object('status', status_code, 'body', left(content, 260)))
          from (select status_code, content from net._http_response order by created desc limit 2) r) as last_responses;
