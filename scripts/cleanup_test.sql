delete from public.messages
 where conversation_id = '8557482f-a419-4451-822b-50dbc65da067'
   and sender_id = '97c2a8fe-6c3c-4516-9b9a-11b4149f45c5'
   and body like 'اختبار إشعارات 0.8.0%';
delete from public.ntfy_topics where topic like 'ingaz-e2e-%';
select count(*) as ntfy_rows from public.ntfy_topics;
