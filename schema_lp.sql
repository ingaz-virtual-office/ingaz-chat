create table if not exists public.link_previews (
  url text primary key,
  title text, description text, image text, site text,
  failed boolean not null default false,
  fetched_at timestamptz not null default now()
);
alter table public.link_previews enable row level security;
