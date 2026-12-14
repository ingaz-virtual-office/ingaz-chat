-- 081: persistent per-account state for agents (e.g. "last message I replied to")
create table if not exists public.agent_state (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  key text not null check (length(key) between 1 and 200),
  value jsonb,
  updated_at timestamptz not null default now(),
  unique (user_id, key)
);
create index if not exists agent_state_user_idx on public.agent_state(user_id);

alter table public.agent_state enable row level security;

drop policy if exists agent_state_own on public.agent_state;
create policy agent_state_own on public.agent_state for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- keep updated_at honest on direct SQL updates too
create or replace function public.agent_state_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists agent_state_touch on public.agent_state;
create trigger agent_state_touch before update on public.agent_state
  for each row execute function public.agent_state_touch();
