-- 085: keep the relay from filling an empty body with its own placeholder.
-- The notification reads: title "إنجاز شات" + body "رسالة جديدة من <الاسم>" — no message text.
create or replace function public.push_ntfy_on_message() returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  sender_name text;
  rec record;
begin
  select coalesce(nullif(display_name, ''), username) into sender_name
    from public.profiles where id = new.sender_id;

  for rec in
    select t.topic
      from public.conversation_members m
      join public.ntfy_topics t on t.user_id = m.user_id
     where m.conversation_id = new.conversation_id
       and m.user_id <> new.sender_id
  loop
    perform net.http_post(
      url := 'https://ntfy.sh/',
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body := jsonb_build_object(
        'topic', rec.topic,
        'title', 'إنجاز شات',
        'message', 'رسالة جديدة من ' || coalesce(sender_name, 'زميل'),
        'priority', 4,
        'tags', jsonb_build_array('speech_balloon'),
        'cache', 'no'
      ),
      timeout_milliseconds := 5000
    );
  end loop;
  return new;
end;
$$;
