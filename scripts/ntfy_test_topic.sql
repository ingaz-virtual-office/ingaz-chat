-- temporary: give mostafa a test ntfy topic so the push function's ntfy leg can be
-- exercised end to end (tester -> mostafa). Removed right after the test.
insert into public.ntfy_topics (user_id, topic)
values ('be47f3a9-2b19-4a87-b49b-92399956699a', 'ingaz-e2e-owner-9f3c1d2b4a5e6f70')
on conflict (user_id) do update set topic = excluded.topic, updated_at = now();
select user_id, topic from public.ntfy_topics;
