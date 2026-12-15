-- 084: publish the Android notification straight from the database.
-- The edge function runs on a shared IP that ntfy.sh rate-limits (HTTP 429), so the
-- publish happens here with pg_net instead, from the database host.
-- Privacy: the notification carries NO message text and no preview — only who wrote it.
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
        'title', 'رسالة جديدة من ' || coalesce(sender_name, 'زميل'),
        'message', '',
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

drop trigger if exists push_ntfy_on_message on public.messages;
create trigger push_ntfy_on_message
  after insert on public.messages
  for each row execute function public.push_ntfy_on_message();
