-- Paid entry (ticket 07): the ID check for big prizes. The provider checks the person off chain; Tesoro keeps only the
-- provider's person reference per wallet, never ID data, and nothing of it goes on chain: a claim carries an
-- HMAC of the person and the Tournament (the nullifier), which links no two Tournaments.
-- A wallet's identity comes from one verified session and lasts while that session stays verified (ticket 21, founders
-- 2026-12-13): the provider revoking it withdraws the identity, so the server co-signs no claim until a fresh check of
-- the wallet passes. A later check of a wallet whose identity stands changes nothing.
-- A provider's events can arrive late or twice: each session keeps the time of the last event applied, and an older
-- one changes nothing.
-- The nullifier first issued to a person for a Tournament is kept and issued again, so changing the secret (or two
-- servers with different ones) can never give one person two nullifiers for one Tournament.
-- Undo: drop the functions, then the three tables.

create table if not exists public.kyc_sessions (
  session text primary key,
  wallet text not null,
  provider text not null,
  status text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  -- The provider's time of the last event applied, in ms; null until one with a time arrives.
  provider_at bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists kyc_sessions_wallet on public.kyc_sessions (wallet, created_at desc);

create table if not exists public.kyc_identities (
  wallet text primary key,
  person text not null,
  provider text not null,
  -- The verified session this identity comes from; it lasts while that session's status stays 'verified'.
  session text not null references public.kyc_sessions (session),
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

-- A provider's result for a session, at the provider's time `p_at` (ms; null when it gives none). An event older than
-- the last one applied changes nothing. A verified one gives the session's wallet this identity unless the wallet's
-- identity still stands. Returns the session's wallet, or null for an unknown session.
create or replace function public.kyc_session_result(p_session text, p_status text, p_person text, p_at bigint default null) returns text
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
  select * into s from public.kyc_sessions where session = p_session for update;
  if not found then
    return null;
  end if;
  if p_at is not null and s.provider_at is not null and p_at < s.provider_at then
    return s.wallet;
  end if;
  update public.kyc_sessions set status = p_status, provider_at = coalesce(p_at, provider_at), updated_at = now() where session = p_session;
  if p_status = 'verified' then
    insert into public.kyc_identities as i (wallet, person, provider, session) values (s.wallet, p_person, s.provider, p_session)
    on conflict (wallet) do update set person = excluded.person, provider = excluded.provider, session = excluded.session, verified_at = now()
    where not exists (select 1 from public.kyc_sessions v where v.session = i.session and v.status = 'verified');
  end if;
  return s.wallet;
end $$;

-- The wallet's identity while the session it came from stays verified.
create or replace function public.kyc_identity_of(p_wallet text) returns jsonb
language sql stable as $$
  select jsonb_build_object('person', i.person, 'provider', i.provider, 'verified_at', i.verified_at)
  from public.kyc_identities i join public.kyc_sessions v on v.session = i.session and v.status = 'verified'
  where i.wallet = p_wallet;
$$;

-- A session and whether its wallet's identity stands.
create or replace function public.kyc_session_of(p_session text) returns jsonb
language sql stable as $$
  select jsonb_build_object('wallet', s.wallet, 'status', s.status, 'verified', public.kyc_identity_of(s.wallet) is not null)
  from public.kyc_sessions s
  where s.session = p_session;
$$;

-- The nullifier of a person for Tournament n: the one issued first, else `p_nullifier`, which is then kept.
create or replace function public.kyc_nullifier(p_provider text, p_person text, p_n bigint, p_nullifier text) returns text
language sql as $$
  insert into public.kyc_nullifiers (provider, person, n, nullifier) values (p_provider, p_person, p_n, p_nullifier) on conflict do nothing;
  select nullifier from public.kyc_nullifiers where provider = p_provider and person = p_person and n = p_n;
$$;

revoke all on function public.kyc_session_put(text, text, text) from public, anon, authenticated;
revoke all on function public.kyc_session_result(text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.kyc_session_of(text) from public, anon, authenticated;
revoke all on function public.kyc_identity_of(text) from public, anon, authenticated;
revoke all on function public.kyc_nullifier(text, text, bigint, text) from public, anon, authenticated;
