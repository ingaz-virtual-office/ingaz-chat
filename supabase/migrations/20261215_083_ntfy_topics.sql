-- 083: private ntfy.sh topic per user — background notifications for the Android build
-- without Firebase (no Google account, no card). Each user gets one random topic that
-- only they can read; the `push` edge function (service role) publishes to it when a
-- message arrives and the app is not open.
create table if not exists public.ntfy_topics (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  topic      text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.ntfy_topics enable row level security;

drop policy if exists ntfy_topics_own on public.ntfy_topics;
create policy ntfy_topics_own on public.ntfy_topics
  for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- topics are secrets: never short or guessable
alter table public.ntfy_topics drop constraint if exists ntfy_topic_len;
alter table public.ntfy_topics add constraint ntfy_topic_len check (char_length(topic) >= 20);

grant select, insert, update, delete on public.ntfy_topics to authenticated;
