-- Quick play (ticket 04): the head-to-head Games Quick play may use and its entry, one row per Account, set on the
-- Player's own Account page. No row means the default: every head-to-head Game and the smallest entry.
-- The app checks the Games and the entry against its own lists, which change without a migration; the table only
-- keeps at least one Game. Server (service role) only.
-- Undo: drop the table.
create table if not exists public.quick_play_settings (
  account text primary key,
  games text[] not null check (cardinality(games) > 0),
  entry integer not null check (entry > 0),
  updated_at timestamptz not null default now()
);

alter table public.quick_play_settings enable row level security;
revoke all on public.quick_play_settings from anon, authenticated;
