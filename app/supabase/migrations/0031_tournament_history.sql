-- Paid entry (ticket 07): the Tournament's history. tesoro_core logs each Tournament step as an event (`emit!`, a
-- "Program data:" line); the keeper reads the transactions of each Tournament account and stores every event tesoro_core
-- itself logged, keyed by transaction and instruction position, so two prizes paid in one transaction are two rows.
-- The draw never depends on these rows: its inputs live on chain (Tournament account, TXP records).
-- `tournament_records` keeps each Tournament's sealed TXP records once the draw is in, because the keeper closes the
-- records after the claim window and "check the draw" still needs them; the Tournament account (randomness, total TXP,
-- plan, big winners) stays on chain, so a reader checks the copy against it.
-- Undo: drop the functions, then the three tables.

create table if not exists public.tournament_events (
  signature text not null,
  -- The transaction's top-level instruction that logged it, and its place among that instruction's core events.
  ix smallint not null check (ix >= 0),
  seq smallint not null check (seq >= 0),
  slot bigint not null,
  block_time bigint,
  n bigint not null check (n > 0),
  name text not null check (name in (
    'TournamentOpened', 'TournamentSealed', 'RecordExcluded', 'DrawRequested', 'DrawAsked', 'TournamentDrawn',
    'BigPrizeResolved', 'BigPrizeClaimed', 'BigPrizeVoided', 'SmallPrizePaid', 'TournamentRolledOver'
  )),
  payload jsonb not null,
  primary key (signature, ix, seq)
);
create index if not exists tournament_events_n on public.tournament_events (n, name);

create table if not exists public.tournament_records (
  n bigint not null check (n > 0),
  account text not null,
  record text not null,
  -- u64 values as text: TXP and line positions can pass 2^53.
  txp text not null,
  sealed_start text not null,
  excluded boolean not null,
  primary key (n, account)
);

-- Where the keeper's read of each Tournament account's transactions has got to (newest signature stored), whether the
-- Tournament is finished (closed, records and shards closed, and read after that), and how many sealed records are kept
-- (null until they are; the keeper closes no record before).
create table if not exists public.tournament_scan (
  n bigint primary key check (n > 0),
  newest text,
  done boolean not null default false,
  records bigint
);

alter table public.tournament_events enable row level security;
alter table public.tournament_records enable row level security;
alter table public.tournament_scan enable row level security;
revoke all on public.tournament_events from anon, authenticated;
revoke all on public.tournament_records from anon, authenticated;
revoke all on public.tournament_scan from anon, authenticated;

-- One event; false when it was already stored.
create or replace function public.ingest_tournament_event(p jsonb) returns boolean
language plpgsql as $$
declare
  added int;
begin
  insert into public.tournament_events (signature, ix, seq, slot, block_time, n, name, payload)
  values (p->>'signature', (p->>'ix')::smallint, (p->>'seq')::smallint, (p->>'slot')::bigint, (p->>'block_time')::bigint, (p->>'n')::bigint, p->>'name', p->'payload')
  on conflict do nothing;
  get diagnostics added = row_count;
  return added > 0;
end $$;

-- A Tournament's sealed records ([{ account, record, txp, sealed_start, excluded }]); rows already stored are kept.
-- Returns how many records the Tournament now has stored.
create or replace function public.save_tournament_records(p_n bigint, p_rows jsonb) returns bigint
language plpgsql as $$
declare
  total bigint;
begin
  insert into public.tournament_records (n, account, record, txp, sealed_start, excluded)
  select p_n, r->>'account', r->>'record', r->>'txp', r->>'sealed_start', (r->>'excluded')::boolean
  from jsonb_array_elements(p_rows) r
  on conflict do nothing;
  select count(*) into total from public.tournament_records where n = p_n;
  insert into public.tournament_scan (n, records) values (p_n, total)
  on conflict (n) do update set records = excluded.records;
  return total;
end $$;

create or replace function public.tournament_records_of(p_n bigint) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('account', account, 'record', record, 'txp', txp, 'sealed_start', sealed_start, 'excluded', excluded) order by (sealed_start::numeric)), '[]'::jsonb)
  from public.tournament_records where n = p_n;
$$;

-- A Tournament's events in chain order.
create or replace function public.tournament_events_of(p_n bigint) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('signature', signature, 'ix', ix, 'seq', seq, 'slot', slot, 'block_time', block_time, 'name', name, 'payload', payload) order by slot, signature, ix, seq), '[]'::jsonb)
  from public.tournament_events where n = p_n;
$$;

-- The prizes an Account won, newest Tournament first (the prize notifications and the claim screen).
create or replace function public.tournament_prizes_of(p_account text) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('signature', signature, 'slot', slot, 'block_time', block_time, 'n', n, 'name', name, 'payload', payload) order by n desc, slot desc), '[]'::jsonb)
  from public.tournament_events
  where name in ('BigPrizeResolved', 'BigPrizeClaimed', 'SmallPrizePaid') and payload->>'account' = p_account
    and (name <> 'BigPrizeResolved' or (payload->>'won')::boolean)
    and (name <> 'SmallPrizePaid' or not (payload->>'to_rollover')::boolean);
$$;

create or replace function public.tournament_scan_of(p_n bigint) returns jsonb
language sql stable as $$
  select jsonb_build_object('newest', newest, 'done', done, 'records', records) from public.tournament_scan where n = p_n;
$$;

create or replace function public.set_tournament_scan(p_n bigint, p_newest text, p_done boolean) returns boolean
language sql as $$
  insert into public.tournament_scan (n, newest, done) values (p_n, p_newest, p_done)
  on conflict (n) do update set newest = coalesce(excluded.newest, tournament_scan.newest), done = excluded.done;
  select true;
$$;

create index if not exists tournament_events_account on public.tournament_events ((payload->>'account')) where name in ('BigPrizeResolved', 'BigPrizeClaimed', 'SmallPrizePaid');

revoke all on function public.ingest_tournament_event(jsonb) from public, anon, authenticated;
revoke all on function public.save_tournament_records(bigint, jsonb) from public, anon, authenticated;
revoke all on function public.tournament_records_of(bigint) from public, anon, authenticated;
revoke all on function public.tournament_events_of(bigint) from public, anon, authenticated;
revoke all on function public.tournament_prizes_of(text) from public, anon, authenticated;
revoke all on function public.tournament_scan_of(bigint) from public, anon, authenticated;
revoke all on function public.set_tournament_scan(bigint, text, boolean) from public, anon, authenticated;
