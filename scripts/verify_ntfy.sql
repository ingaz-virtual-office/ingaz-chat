insert into public.ntfy_topics (user_id, topic)
values ('97c2a8fe-6c3c-4516-9b9a-11b4149f45c5', 'ingaz-verify-4b7c2e91d5a8f360')
on conflict (user_id) do update set topic = excluded.topic, updated_at = now();
insert into public.messages (conversation_id, sender_id, kind, body)
values ('8557482f-a419-4451-822b-50dbc65da067', 'be47f3a9-2b19-4a87-b49b-92399956699a', 'text', 'تحقق نهائي من نص الإشعار')
returning id
