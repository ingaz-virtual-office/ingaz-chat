-- API keys for external agents (0.5.0)
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists api_keys_user_idx on public.api_keys(user_id);

alter table public.api_keys enable row level security;

drop policy if exists api_keys_select_own on public.api_keys;
create policy api_keys_select_own on public.api_keys for select to authenticated using (user_id = auth.uid());

-- create: returns the plaintext key exactly once
create or replace function public.api_key_create(p_name text)
returns table (id uuid, api_key text)
language plpgsql security definer set search_path = public, extensions as $$
declare v_key text; v_hash text; v_id uuid;
begin
  if auth.uid() is null then raise exception 'auth required'; end if;
  v_key := 'ingaz_' || encode(extensions.gen_random_bytes(24), 'hex');
  v_hash := encode(extensions.digest(v_key, 'sha256'), 'hex');
  insert into public.api_keys(user_id, name, key_hash)
    values (auth.uid(), coalesce(nullif(trim(p_name), ''), 'API key'), v_hash)
    returning api_keys.id into v_id;
  return query select v_id, v_key;
end $$;

create or replace function public.api_key_list()
returns table (id uuid, name text, created_at timestamptz, last_used_at timestamptz, revoked_at timestamptz)
language sql security definer set search_path = public as $$
  select k.id, k.name, k.created_at, k.last_used_at, k.revoked_at
  from public.api_keys k where k.user_id = auth.uid() order by k.created_at desc;
$$;

create or replace function public.api_key_revoke(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.api_keys set revoked_at = now()
    where id = p_id and user_id = auth.uid() and revoked_at is null;
  return found;
end $$;

revoke all on public.api_keys from anon;
grant select on public.api_keys to authenticated;
