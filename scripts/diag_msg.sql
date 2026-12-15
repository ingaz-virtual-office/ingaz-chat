insert into public.messages (conversation_id, sender_id, kind, body)
values ('8557482f-a419-4451-822b-50dbc65da067', '97c2a8fe-6c3c-4516-9b9a-11b4149f45c5', 'text', 'اختبار إشعارات 0.8.0 — بدون نص')
returning id, created_at
