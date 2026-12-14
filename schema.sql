-- Ingaz Chat v0.1.0 schema
create extension if not exists "pgcrypto";
create extension if not exists "citext";

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username citext not null unique,
  display_name text not null,
  recovery_email text,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy "profiles select" on public.profiles for select to authenticated using (true);
create policy "profiles insert own" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profiles update own" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('dm','group')),
  title text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
alter table public.conversations enable row level security;

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
alter table public.conversation_members enable row level security;

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  kind text not null default 'text' check (kind in ('text','image','file','audio')),
  body text,
  attachment_path text,
  attachment_name text,
  attachment_mime text,
  attachment_size bigint,
  created_at timestamptz not null default now()
);
create index if not exists messages_conv_created_idx on public.messages (conversation_id, created_at desc);
alter table public.messages enable row level security;

create table if not exists public.message_receipts (
  message_id uuid not null references public.messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  delivered_at timestamptz,
  read_at timestamptz,
  primary key (message_id, user_id)
);
alter table public.message_receipts enable row level security;

create or replace function public.is_member(p_conv uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.conversation_members m
                 where m.conversation_id = p_conv and m.user_id = auth.uid());
$$;

create policy "conversations select member" on public.conversations for select to authenticated using (public.is_member(id));
create policy "conversations insert self" on public.conversations for insert to authenticated with check (created_by = auth.uid());
create policy "conversations update member" on public.conversations for update to authenticated using (public.is_member(id));

create policy "members select" on public.conversation_members for select to authenticated
  using (user_id = auth.uid() or public.is_member(conversation_id));
create policy "members update self" on public.conversation_members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "messages select member" on public.messages for select to authenticated using (public.is_member(conversation_id));
create policy "messages insert member" on public.messages for insert to authenticated
  with check (sender_id = auth.uid() and public.is_member(conversation_id));

create policy "receipts select" on public.message_receipts for select to authenticated
  using (user_id = auth.uid()
         or exists (select 1 from public.messages m where m.id = message_id and public.is_member(m.conversation_id)));

create or replace function public.bump_conversation() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.conversations set last_message_at = new.created_at where id = new.conversation_id;
  return new;
end $$;
drop trigger if exists on_message_insert on public.messages;
create trigger on_message_insert after insert on public.messages
for each row execute function public.bump_conversation();

create or replace function public.username_available(p_username text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where username = lower(trim(p_username)));
$$;

create or replace function public.find_users(p_query text)
returns table (id uuid, username text, display_name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, p.display_name
  from public.profiles p
  where p.id <> auth.uid()
    and (p.username ilike '%' || trim(p_query) || '%' or p.display_name ilike '%' || trim(p_query) || '%')
  order by (p.username = lower(trim(p_query))) desc, p.username
  limit 10;
$$;

create or replace function public.create_dm(p_username text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); v_other uuid; v_conv uuid;
begin
  if v_me is null then raise exception 'not_authenticated'; end if;
  select id into v_other from public.profiles where username = lower(trim(p_username));
  if v_other is null then raise exception 'user_not_found'; end if;
  if v_other = v_me then raise exception 'cannot_dm_self'; end if;
  select c.id into v_conv
    from public.conversations c
    join public.conversation_members a on a.conversation_id = c.id and a.user_id = v_me
    join public.conversation_members b on b.conversation_id = c.id and b.user_id = v_other
   where c.kind = 'dm' limit 1;
  if v_conv is not null then return v_conv; end if;
  insert into public.conversations(kind, created_by) values ('dm', v_me) returning id into v_conv;
  insert into public.conversation_members(conversation_id, user_id) values (v_conv, v_me), (v_conv, v_other);
  return v_conv;
end $$;

create or replace function public.create_group(p_title text, p_usernames text[])
returns uuid language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); v_conv uuid; u text; v_id uuid;
begin
  if v_me is null then raise exception 'not_authenticated'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'title_required'; end if;
  insert into public.conversations(kind, title, created_by) values ('group', trim(p_title), v_me) returning id into v_conv;
  insert into public.conversation_members(conversation_id, user_id) values (v_conv, v_me);
  foreach u in array coalesce(p_usernames, '{}'::text[]) loop
    select id into v_id from public.profiles where username = lower(trim(u));
    if v_id is not null then
      insert into public.conversation_members(conversation_id, user_id) values (v_conv, v_id) on conflict do nothing;
    end if;
  end loop;
  return v_conv;
end $$;

create or replace function public.add_group_member(p_conv uuid, p_username text)
returns void language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.is_member(p_conv) then raise exception 'not_member'; end if;
  if (select kind from public.conversations where id = p_conv) <> 'group' then raise exception 'not_group'; end if;
  select id into v_id from public.profiles where username = lower(trim(p_username));
  if v_id is null then raise exception 'user_not_found'; end if;
  insert into public.conversation_members(conversation_id, user_id) values (p_conv, v_id) on conflict do nothing;
end $$;

create or replace function public.list_conversations()
returns table (
  id uuid, kind text, title text, last_message_at timestamptz,
  unread bigint, member_count bigint, peer_username text, peer_name text,
  last_body text, last_kind text, last_sender uuid
) language sql stable security definer set search_path = public as $$
  select c.id, c.kind, c.title, c.last_message_at,
    (select count(*) from public.messages m
      where m.conversation_id = c.id and m.sender_id <> auth.uid() and m.created_at > me.last_read_at) as unread,
    (select count(*) from public.conversation_members x where x.conversation_id = c.id) as member_count,
    (select p.username::text from public.conversation_members x join public.profiles p on p.id = x.user_id
      where x.conversation_id = c.id and x.user_id <> auth.uid() and c.kind = 'dm' limit 1) as peer_username,
    (select p.display_name from public.conversation_members x join public.profiles p on p.id = x.user_id
      where x.conversation_id = c.id and x.user_id <> auth.uid() and c.kind = 'dm' limit 1) as peer_name,
    lm.body, lm.kind, lm.sender_id
  from public.conversations c
  join public.conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
  left join lateral (select m.body, m.kind, m.sender_id from public.messages m
                      where m.conversation_id = c.id order by m.created_at desc limit 1) lm on true
  order by c.last_message_at desc nulls last
  limit 200;
$$;

create or replace function public.conversation_members_list(p_conv uuid)
returns table (user_id uuid, username text, display_name text, last_read_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, p.display_name, m.last_read_at
  from public.conversation_members m join public.profiles p on p.id = m.user_id
  where m.conversation_id = p_conv and public.is_member(p_conv);
$$;

create or replace function public.mark_delivered(p_conv uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_conv) then return; end if;
  insert into public.message_receipts(message_id, user_id, delivered_at)
  select m.id, auth.uid(), now() from public.messages m
   where m.conversation_id = p_conv and m.sender_id <> auth.uid()
  on conflict (message_id, user_id) do update
    set delivered_at = coalesce(public.message_receipts.delivered_at, excluded.delivered_at);
end $$;

create or replace function public.mark_read(p_conv uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_conv) then return; end if;
  insert into public.message_receipts(message_id, user_id, delivered_at, read_at)
  select m.id, auth.uid(), now(), now() from public.messages m
   where m.conversation_id = p_conv and m.sender_id <> auth.uid()
  on conflict (message_id, user_id) do update
    set delivered_at = coalesce(public.message_receipts.delivered_at, now()),
        read_at = coalesce(public.message_receipts.read_at, now());
  update public.conversation_members set last_read_at = now()
   where conversation_id = p_conv and user_id = auth.uid();
end $$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, username, display_name, recovery_email)
  values (new.id,
          lower(coalesce(nullif(new.raw_user_meta_data->>'username', ''), split_part(new.email, '@', 1))),
          coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), nullif(new.raw_user_meta_data->>'username', ''), split_part(new.email, '@', 1)),
          nullif(new.raw_user_meta_data->>'recovery_email', ''))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute function public.handle_new_user();

alter publication supabase_realtime add table public.messages;
alter publication supabase_realtime add table public.message_receipts;
alter publication supabase_realtime add table public.conversations;
alter publication supabase_realtime add table public.conversation_members;

insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-media', 'chat-media', false, 26214400)
on conflict (id) do nothing;

create or replace function public.path_conv_id(p_name text) returns uuid
language plpgsql stable as $$
begin
  return (split_part(p_name, '/', 1))::uuid;
exception when others then return null;
end $$;

create policy "chat media read" on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and public.is_member(public.path_conv_id(name)));
create policy "chat media write" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-media' and public.is_member(public.path_conv_id(name)));

-- allow a sender to delete their own message (0.4.3)
drop policy if exists messages_delete_own on public.messages;
create policy messages_delete_own on public.messages for delete to authenticated using (sender_id = auth.uid());
