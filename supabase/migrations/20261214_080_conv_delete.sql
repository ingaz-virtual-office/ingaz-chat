-- 080: delete a whole conversation (for me / for everyone) + activity log
-- "for me"  -> conversation_members.cleared_at; it reappears when a newer message arrives
-- "everyone"-> conversations.deleted_at; hidden for all members and no new messages accepted

create table if not exists public.activity_log (
  id bigserial primary key,
  actor uuid references auth.users(id) on delete set null,
  action text not null,
  target_type text,
  target_id uuid,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.activity_log enable row level security;
revoke all on public.activity_log from anon, authenticated;

alter table public.conversation_members add column if not exists cleared_at timestamptz;
alter table public.conversations add column if not exists deleted_at timestamptz;
alter table public.conversations add column if not exists deleted_by uuid references auth.users(id) on delete set null;

create or replace function public.delete_conversation(p_conv uuid, p_for_everyone boolean default false)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_member boolean;
  v_kind text;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  select exists (select 1 from public.conversation_members m
                  where m.conversation_id = p_conv and m.user_id = v_uid) into v_member;
  if not v_member then
    raise exception 'not a member of this conversation';
  end if;
  select kind into v_kind from public.conversations where id = p_conv;
  if v_kind is null then
    raise exception 'conversation not found';
  end if;

  if p_for_everyone then
    update public.conversations set deleted_at = now(), deleted_by = v_uid where id = p_conv;
  else
    update public.conversation_members
       set cleared_at = now(), unread_override = false
     where conversation_id = p_conv and user_id = v_uid;
  end if;

  insert into public.activity_log (actor, action, target_type, target_id, meta)
  values (v_uid,
          case when p_for_everyone then 'conversation.delete_everyone' else 'conversation.delete_me' end,
          'conversation', p_conv,
          jsonb_build_object('kind', v_kind, 'for_everyone', p_for_everyone));

  return case when p_for_everyone then 'everyone' else 'me' end;
end $$;

revoke all on function public.delete_conversation(uuid, boolean) from anon;
grant execute on function public.delete_conversation(uuid, boolean) to authenticated;

-- a deleted-for-everyone conversation stays unreadable for all members
drop policy if exists "messages select member" on public.messages;
create policy "messages select member" on public.messages for select to authenticated
  using (public.is_member(conversation_id)
         and not exists (select 1 from public.conversations c
                          where c.id = conversation_id and c.deleted_at is not null));

create or replace function public.block_message_in_deleted_conv()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.conversations c
              where c.id = new.conversation_id and c.deleted_at is not null) then
    raise exception 'conversation was deleted';
  end if;
  return new;
end $$;

drop trigger if exists block_message_in_deleted_conv on public.messages;
create trigger block_message_in_deleted_conv before insert on public.messages
  for each row execute function public.block_message_in_deleted_conv();

-- list_conversations: hide deleted-for-everyone, and hide a conversation the user
-- cleared until a message newer than cleared_at arrives
create or replace function public.list_conversations(p_include_archived boolean default false)
returns TABLE(id uuid, kind text, title text, last_message_at timestamptz, unread bigint, member_count bigint,
              peer_username text, peer_name text, last_body text, last_kind text, last_sender uuid,
              peer_avatar text, muted_until timestamptz, archived_at timestamptz, pinned_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.kind, c.title, c.last_message_at,
    (select count(*) from public.messages m
      where m.conversation_id = c.id and m.sender_id <> auth.uid()
        and m.created_at > greatest(me.last_read_at, coalesce(me.cleared_at, me.last_read_at)))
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
  where (p_include_archived or me.archived_at is null)
    and c.deleted_at is null
    and (me.cleared_at is null
         or exists (select 1 from public.messages m2
                     where m2.conversation_id = c.id and m2.created_at > me.cleared_at))
  order by (me.pinned_at is not null) desc, c.last_message_at desc nulls last
  limit 200;
$$;
