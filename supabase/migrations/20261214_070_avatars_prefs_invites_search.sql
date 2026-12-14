-- 0.7.0: avatars, conversation prefs (mute/archive/pin/unread), invites, message search

-- ---------- 1) avatars ----------
alter table public.profiles add column if not exists avatar_url text;

create or replace function public.update_profile(p_display_name text default null, p_avatar_url text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'auth required'; end if;
  update public.profiles
     set display_name = coalesce(nullif(btrim(p_display_name), ''), display_name),
         avatar_url   = coalesce(nullif(btrim(p_avatar_url), ''), avatar_url)
   where id = auth.uid();
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 2097152;

drop policy if exists avatars_read on storage.objects;
create policy avatars_read on storage.objects for select using (bucket_id = 'avatars');
drop policy if exists avatars_insert on storage.objects;
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists avatars_update on storage.objects;
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- 2) conversation preferences ----------
drop function if exists public.conversation_members_list(uuid);
drop function if exists public.list_conversations();

alter table public.conversation_members add column if not exists muted_until timestamptz;
alter table public.conversation_members add column if not exists archived_at timestamptz;
alter table public.conversation_members add column if not exists pinned_at timestamptz;
alter table public.conversation_members add column if not exists unread_override boolean not null default false;

create or replace function public.conv_mute(p_conv uuid, p_minutes int)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.conversation_members
     set muted_until = case when p_minutes is null or p_minutes <= 0 then null else now() + (p_minutes || ' minutes')::interval end
   where conversation_id = p_conv and user_id = auth.uid();
end $$;

create or replace function public.conv_archive(p_conv uuid, p_archived boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.conversation_members
     set archived_at = case when p_archived then now() else null end
   where conversation_id = p_conv and user_id = auth.uid();
end $$;

create or replace function public.conv_pin(p_conv uuid, p_pinned boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.conversation_members
     set pinned_at = case when p_pinned then now() else null end
   where conversation_id = p_conv and user_id = auth.uid();
end $$;

create or replace function public.conv_mark_unread(p_conv uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.conversation_members set unread_override = true
   where conversation_id = p_conv and user_id = auth.uid();
end $$;

create or replace function public.list_conversations(p_include_archived boolean default false)
returns TABLE(id uuid, kind text, title text, last_message_at timestamptz, unread bigint, member_count bigint,
              peer_username text, peer_name text, last_body text, last_kind text, last_sender uuid,
              peer_avatar text, muted_until timestamptz, archived_at timestamptz, pinned_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.kind, c.title, c.last_message_at,
    (select count(*) from public.messages m
      where m.conversation_id = c.id and m.sender_id <> auth.uid() and m.created_at > me.last_read_at)
      + case when me.unread_override then 1 else 0 end as unread,
    (select count(*) from public.conversation_members x where x.conversation_id = c.id) as member_count,
    (select p.username::text from public.conversation_members x join public.profiles p on p.id = x.user_id
      where x.conversation_id = c.id and x.user_id <> auth.uid() and c.kind = 'dm' limit 1) as peer_username,
    (select p.display_name from public.conversation_members x join public.profiles p on p.id = x.user_id
      where x.conversation_id = c.id and x.user_id <> auth.uid() and c.kind = 'dm' limit 1) as peer_name,
    lm.body, lm.kind, lm.sender_id,
    (select p.avatar_url from public.conversation_members x join public.profiles p on p.id = x.user_id
      where x.conversation_id = c.id and x.user_id <> auth.uid() and c.kind = 'dm' limit 1) as peer_avatar,
    me.muted_until, me.archived_at, me.pinned_at
  from public.conversations c
  join public.conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
  left join lateral (select m.body, m.kind, m.sender_id from public.messages m
                      where m.conversation_id = c.id order by m.created_at desc limit 1) lm on true
  where p_include_archived or me.archived_at is null
  order by (me.pinned_at is not null) desc, c.last_message_at desc nulls last
  limit 200;
$$;

create or replace function public.conversation_members_list(p_conv uuid)
returns TABLE(user_id uuid, username text, display_name text, last_read_at timestamptz, avatar_url text)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, p.display_name, m.last_read_at, p.avatar_url
  from public.conversation_members m join public.profiles p on p.id = m.user_id
  where m.conversation_id = p_conv and public.is_member(p_conv);
$$;

-- clear the manual unread flag when the user actually reads
create or replace function public.mark_read(p_conv uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.conversation_members set last_read_at = now(), unread_override = false
   where conversation_id = p_conv and user_id = auth.uid();
  update public.message_receipts r set read_at = coalesce(r.read_at, now())
   where r.user_id = auth.uid()
     and r.message_id in (select id from public.messages where conversation_id = p_conv);
end $$;

-- ---------- 3) invites ----------
create table if not exists public.invites (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references public.profiles(id) on delete set null,
  used_at timestamptz
);
alter table public.invites enable row level security;
drop policy if exists invites_select_own on public.invites;
create policy invites_select_own on public.invites for select to authenticated using (created_by = auth.uid());

create or replace function public.create_invite()
returns text language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  if auth.uid() is null then raise exception 'auth required'; end if;
  v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  insert into public.invites(code, created_by) values (v_code, auth.uid());
  return v_code;
end $$;

create or replace function public.redeem_invite(p_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_inv public.invites; v_conv uuid;
begin
  if auth.uid() is null then raise exception 'auth required'; end if;
  select * into v_inv from public.invites where code = upper(btrim(p_code)) for update;
  if not found then raise exception 'الكود مش موجود';
  elsif v_inv.used_at is not null then raise exception 'الكود مستخدم';
  elsif v_inv.expires_at < now() then raise exception 'الكود انتهى';
  elsif v_inv.created_by = auth.uid() then raise exception 'الكود بتاعك انت';
  end if;
  update public.invites set used_at = now(), used_by = auth.uid() where id = v_inv.id;
  select public.create_dm_service(v_inv.created_by, auth.uid()) into v_conv;
  return v_conv;
end $$;

-- ---------- 4) message search ----------
create extension if not exists pg_trgm;
create index if not exists messages_body_trgm on public.messages using gin (body gin_trgm_ops);

create or replace function public.search_messages(p_query text, p_limit int default 30)
returns TABLE(message_id uuid, conversation_id uuid, body text, created_at timestamptz,
              sender_name text, peer_name text, conv_title text)
language sql stable security definer set search_path = public as $$
  select m.id, m.conversation_id, m.body, m.created_at,
         sp.display_name,
         (select p.display_name from public.conversation_members x join public.profiles p on p.id = x.user_id
           where x.conversation_id = m.conversation_id and x.user_id <> auth.uid() limit 1),
         c.title
  from public.messages m
  join public.conversation_members me on me.conversation_id = m.conversation_id and me.user_id = auth.uid()
  join public.conversations c on c.id = m.conversation_id
  left join public.profiles sp on sp.id = m.sender_id
  where coalesce(btrim(p_query), '') <> ''
    and m.body ilike '%' || btrim(p_query) || '%'
  order by m.created_at desc
  limit least(coalesce(p_limit, 30), 100);
$$;
