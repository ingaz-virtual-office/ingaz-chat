-- AI teammates, caps, admin controls (0.2.0)
alter table public.profiles add column if not exists is_admin boolean not null default false;
alter table public.profiles add column if not exists last_seen_at timestamptz;
update public.profiles set is_admin = true where username = 'mostafa';

create table if not exists public.bots (
  username citext primary key references public.profiles(username) on delete cascade,
  role text not null default '',
  priority int not null default 100,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.bots enable row level security;
create policy "bots read" on public.bots for select to authenticated using (true);

create table if not exists public.ai_usage (
  day date not null,
  persona text not null,
  count int not null default 0,
  primary key (day, persona)
);
alter table public.ai_usage enable row level security;

insert into public.bots (username, role, priority, enabled) values
  ('seif','مدير عام المنتج',1,true),
  ('hend','مديرة المنتج',2,true),
  ('yasser','قائد التطوير',3,true),
  ('maryam','مطوّرة التطبيق',4,true),
  ('layla','محاسبة إنجاز كاش',5,true),
  ('nour','المساعدة الشخصية',6,true),
  ('ziad','الباك إند والأمان',7,true),
  ('fady','تصميم الواجهات وتجربة المستخدم',8,true),
  ('jomana','الاختبار والجودة',9,true),
  ('rawan','التسويق',10,true),
  ('amir','المبيعات',11,true),
  ('nadia','الدعم',12,true),
  ('mona','القانوني والخصوصية',13,true),
  ('adam','مستكشف التقنيات',14,true)
on conflict (username) do nothing;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false);
$$;

create or replace function public.ai_cap_take(p_persona text, p_total int, p_per int)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_day date := current_date; v_total int; v_mine int;
begin
  select coalesce(sum(count),0) into v_total from public.ai_usage where day = v_day;
  select coalesce(count,0) into v_mine from public.ai_usage where day = v_day and persona = p_persona;
  if v_total >= p_total or v_mine >= p_per then return false; end if;
  insert into public.ai_usage(day, persona, count) values (v_day, p_persona, 1)
  on conflict (day, persona) do update set count = public.ai_usage.count + 1;
  return true;
end $$;

create or replace function public.create_dm_service(p_user_a uuid, p_user_b uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_conv uuid;
begin
  select c.id into v_conv from public.conversations c
    join public.conversation_members a on a.conversation_id = c.id and a.user_id = p_user_a
    join public.conversation_members b on b.conversation_id = c.id and b.user_id = p_user_b
   where c.kind = 'dm' limit 1;
  if v_conv is not null then return v_conv; end if;
  insert into public.conversations(kind, created_by) values ('dm', p_user_a) returning id into v_conv;
  insert into public.conversation_members(conversation_id, user_id) values (v_conv, p_user_a), (v_conv, p_user_b);
  return v_conv;
end $$;

create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = public as $$
  update public.profiles set last_seen_at = now() where id = auth.uid();
$$;

create or replace function public.admin_bots()
returns table (username text, display_name text, role text, priority int, enabled boolean, last_seen_at timestamptz, sent_today int)
language sql stable security definer set search_path = public as $$
  select b.username, p.display_name, b.role, b.priority, b.enabled, p.last_seen_at,
         coalesce((select u.count from public.ai_usage u where u.day = current_date and u.persona = b.username), 0)
  from public.bots b join public.profiles p on p.username = b.username
  where public.is_admin()
  order by b.priority;
$$;

create or replace function public.admin_set_bot(p_username text, p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  update public.bots set enabled = p_enabled where username = p_username;
end $$;

create or replace function public.admin_set_all_bots(p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  update public.bots set enabled = p_enabled;
end $$;

create or replace function public.admin_send_log(p_limit int default 100)
returns table (sent_at timestamptz, persona text, display_name text, conversation_id uuid, conv_title text, kind text, body text)
language sql stable security definer set search_path = public as $$
  select m.created_at, p.username, p.display_name, m.conversation_id,
         coalesce(c.title, 'محادثة فردية'), m.kind, m.body
  from public.messages m
  join public.profiles p on p.id = m.sender_id
  join public.bots b on b.username = p.username
  join public.conversations c on c.id = m.conversation_id
  where public.is_admin()
  order by m.created_at desc
  limit coalesce(p_limit, 100);
$$;

create or replace function public.bot_targets(p_conv uuid, p_sender uuid)
returns table (user_id uuid, username text, priority int)
language sql stable security definer set search_path = public as $$
  select p.id, p.username::text, b.priority
  from public.conversation_members m
  join public.profiles p on p.id = m.user_id
  join public.bots b on b.username = p.username
  where m.conversation_id = p_conv and p.id <> p_sender and b.enabled
  order by b.priority;
$$;
