-- 082: per-user custom name for a conversation (e.g. "المحاسبة — ليلى")
-- stored per member so each person can name the same thread differently;
-- the default stays the peer's name (dm) or the group title.

alter table public.conversation_members add column if not exists custom_title text;

create or replace function public.conv_rename(p_conv uuid, p_title text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if not exists (select 1 from public.conversation_members m
                  where m.conversation_id = p_conv and m.user_id = v_uid) then
    raise exception 'not a member of this conversation';
  end if;
  if v_title is not null and length(v_title) > 60 then
    raise exception 'name too long (max 60)';
  end if;
  update public.conversation_members
     set custom_title = v_title
   where conversation_id = p_conv and user_id = v_uid;
  insert into public.activity_log (actor, action, target_type, target_id, meta)
  values (v_uid, case when v_title is null then 'conversation.rename_reset' else 'conversation.rename' end,
          'conversation', p_conv, jsonb_build_object('title', v_title));
  return coalesce(v_title, '');
end $$;

revoke all on function public.conv_rename(uuid, text) from anon;
grant execute on function public.conv_rename(uuid, text) to authenticated;

-- list_conversations: expose the custom name (and keep the delete/pin behaviour from 080)
drop function if exists public.list_conversations(boolean);
create or replace function public.list_conversations(p_include_archived boolean default false)
returns TABLE(id uuid, kind text, title text, last_message_at timestamptz, unread bigint, member_count bigint,
              peer_username text, peer_name text, last_body text, last_kind text, last_sender uuid,
              peer_avatar text, muted_until timestamptz, archived_at timestamptz, pinned_at timestamptz,
              custom_title text)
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
    me.muted_until, me.archived_at, me.pinned_at, me.custom_title
  from public.conversations c
  join public.conversation_members me on me.conversation_id = c.id and me.user_id = auth.uid()
  left join lateral (select m.body, m.kind, m.sender_id from public.messages m
                      where m.conversation_id = c.id order by m.created_at desc limit 1) lm on true
  where (p_include_archived or me.archived_at is null)
    and c.deleted_at is null
    and (me.cleared_at is null
         or exists (select 1 from public.messages m2
                     where m2.conversation_id = c.id and m2.created_at > me.cleared_at))
  order by (me.pinned_at is not null) desc, me.pinned_at desc nulls last, c.last_message_at desc nulls last
  limit 200;
$$;
