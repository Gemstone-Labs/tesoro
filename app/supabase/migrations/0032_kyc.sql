-- Paid entry (ticket 07): the ID check for big prizes. The provider checks the person off chain; Tesoro keeps only the
-- provider's person reference per wallet, never ID data, and nothing of it goes on chain: a claim carries an
-- HMAC of the person and the Tournament (the nullifier), which links no two Tournaments.
-- A wallet keeps the first person verified for it; a later check of the same wallet changes nothing.
-- The nullifier first issued to a person for a Tournament is kept and issued again, so changing the secret (or two
-- servers with different ones) can never give one person two nullifiers for one Tournament.
-- Undo: drop the functions, then the three tables.

create table if not exists public.kyc_sessions (
  session text primary key,
  wallet text not null,
  provider text not null,
  status text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists kyc_sessions_wallet on public.kyc_sessions (wallet, created_at desc);

create table if not exists public.kyc_identities (
  wallet text primary key,
  person text not null,
  provider text not null,
  verified_at timestamptz not null default now()
);

create table if not exists public.kyc_nullifiers (
  provider text not null,
  person text not null,
  n bigint not null,
  nullifier text not null check (nullifier ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz not null default now(),
  primary key (provider, person, n)
);

alter table public.kyc_sessions enable row level security;
alter table public.kyc_identities enable row level security;
alter table public.kyc_nullifiers enable row level security;
revoke all on public.kyc_sessions from anon, authenticated;
revoke all on public.kyc_identities from anon, authenticated;
revoke all on public.kyc_nullifiers from anon, authenticated;

create or replace function public.kyc_session_put(p_session text, p_wallet text, p_provider text) returns boolean
language sql as $$
  insert into public.kyc_sessions (session, wallet, provider) values (p_session, p_wallet, p_provider) on conflict do nothing;
  select true;
$$;

-- A provider's result for a session. A verified one records the person for the session's wallet unless that wallet
-- already has one. Returns the session's wallet, or null for an unknown session.
create or replace function public.kyc_session_result(p_session text, p_status text, p_person text) returns text
language plpgsql as $$
declare
  s public.kyc_sessions;
begin
  if p_status not in ('pending', 'verified', 'rejected') then
    raise exception 'unknown ID check status %', p_status;
  end if;
  if p_status = 'verified' and coalesce(p_person, '') = '' then
    raise exception 'a verified ID check needs the person';
  end if;
  update public.kyc_sessions set status = p_status, updated_at = now() where session = p_session returning * into s;
  if not found then
    return null;
  end if;
  if p_status = 'verified' then
    insert into public.kyc_identities (wallet, person, provider) values (s.wallet, p_person, s.provider) on conflict do nothing;
  end if;
  return s.wallet;
end $$;

create or replace function public.kyc_session_of(p_session text) returns jsonb
language sql stable as $$
  select jsonb_build_object('wallet', s.wallet, 'status', s.status, 'verified', i.wallet is not null)
  from public.kyc_sessions s left join public.kyc_identities i on i.wallet = s.wallet
  where s.session = p_session;
$$;

create or replace function public.kyc_identity_of(p_wallet text) returns jsonb
language sql stable as $$
  select jsonb_build_object('person', person, 'provider', provider, 'verified_at', verified_at) from public.kyc_identities where wallet = p_wallet;
$$;

-- The nullifier of a person for Tournament n: the one issued first, else `p_nullifier`, which is then kept.
create or replace function public.kyc_nullifier(p_provider text, p_person text, p_n bigint, p_nullifier text) returns text
language sql as $$
  insert into public.kyc_nullifiers (provider, person, n, nullifier) values (p_provider, p_person, p_n, p_nullifier) on conflict do nothing;
  select nullifier from public.kyc_nullifiers where provider = p_provider and person = p_person and n = p_n;
$$;

revoke all on function public.kyc_session_put(text, text, text) from public, anon, authenticated;
revoke all on function public.kyc_session_result(text, text, text) from public, anon, authenticated;
revoke all on function public.kyc_session_of(text) from public, anon, authenticated;
revoke all on function public.kyc_identity_of(text) from public, anon, authenticated;
revoke all on function public.kyc_nullifier(text, text, bigint, text) from public, anon, authenticated;
