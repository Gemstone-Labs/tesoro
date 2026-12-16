-- Free Challenges (product backlog 03): Block Burst between two Friends with no entry. Nothing here is a Match:
-- no Match key, no Gemas, no TXP, no history event and no prize chance. The Friends API (service role) writes it.
create table public.free_burst (
  id uuid primary key,
  opener text not null,
  guest text not null check (guest <> opener),
  created_at timestamptz not null,
  version integer not null,
  seed text not null,
  -- Null until the guest accepts, and each start until that Player taps Play.
  accepted_at timestamptz,
  opener_started_at timestamptz,
  guest_started_at timestamptz,
  cancelled boolean not null,
  opener_moves jsonb not null,
  guest_moves jsonb not null
);
create index free_burst_opener on public.free_burst (opener, created_at);
create index free_burst_guest on public.free_burst (guest, created_at);
alter table public.free_burst enable row level security;
revoke all on public.free_burst from anon, authenticated;

-- Paid (friend_challenges) and free Challenges share one cap: how many either kind `p_from` opened in the day up to `p_now`.
-- Callers that then open one hold friends_lock, which includes the opener, so two Challenges from one opener cannot both pass the cap.
create function public.friends_challenges_today(p_from text, p_now timestamptz) returns bigint language sql stable as $$
  select (select count(*) from public.friend_challenges where from_account = p_from and created_at > p_now - interval '1 day')
       + (select count(*) from public.free_burst where opener = p_from and created_at > p_now - interval '1 day')
$$;

-- Replaces 0007's version: the cap counts free Challenges too, and a retried Match id is "duplicate" even at the cap.
create or replace function public.friends_challenge(p_from text, p_to text, p_match text, p_now timestamptz, p_max_per_day integer)
returns text language plpgsql as $$
begin
  perform public.friends_lock(p_from, p_to);
  if not public.friends_are(p_from, p_to) then return 'not-friends'; end if;
  delete from public.friend_challenges where from_account = p_from and created_at < p_now - interval '7 days';
  if exists (select 1 from public.friend_challenges where match_id = p_match) then return 'duplicate'; end if;
  if public.friends_challenges_today(p_from, p_now) >= p_max_per_day then return 'challenge-cap'; end if;
  insert into public.friend_challenges (match_id, from_account, to_account, created_at) values (p_match, p_from, p_to, p_now)
  on conflict (match_id) do nothing;
  if not found then return 'duplicate'; end if;
  return 'recorded:' || (select count(*) from public.friend_challenges
    where from_account = p_from and to_account = p_to and created_at > p_now - interval '1 day');
end $$;

-- Result: created | exists (the id is taken: a retried open) | not-friends | too-many.
-- Like friend_challenges, the opener's rows older than 7 days go: a Free Challenge is over within 2 days.
create function public.free_burst_open(p_id uuid, p_opener text, p_guest text, p_now timestamptz, p_seed text, p_max integer)
returns text language plpgsql as $$
begin
  perform public.friends_lock(p_opener, p_guest);
  if exists (select 1 from public.free_burst where id = p_id) then return 'exists'; end if;
  if not public.friends_are(p_opener, p_guest) then return 'not-friends'; end if;
  delete from public.free_burst where opener = p_opener and created_at < p_now - interval '7 days';
  if public.friends_challenges_today(p_opener, p_now) >= p_max then return 'too-many'; end if;
  insert into public.free_burst (id, opener, guest, created_at, version, seed, cancelled, opener_moves, guest_moves)
  values (p_id, p_opener, p_guest, p_now, 0, p_seed, false, '[]'::jsonb, '[]'::jsonb);
  return 'created';
end $$;

-- Writes the row only over version p_version - 1. Accepting (accepted_at set for the first time) also needs the pair to still be
-- Friends, under the same lock as friend removal; an accepted Challenge can still be played even if one removes the other.
create function public.free_burst_save(
  p_id uuid, p_version integer, p_accepted_at timestamptz, p_opener_started_at timestamptz, p_guest_started_at timestamptz,
  p_cancelled boolean, p_opener_moves jsonb, p_guest_moves jsonb
) returns boolean language plpgsql as $$
declare
  cur public.free_burst;
begin
  select * into cur from public.free_burst where id = p_id;
  if not found then return false; end if;
  if cur.accepted_at is null and p_accepted_at is not null then
    perform public.friends_lock(cur.opener, cur.guest);
    if not public.friends_are(cur.opener, cur.guest) then return false; end if;
  end if;
  update public.free_burst set version = p_version, accepted_at = p_accepted_at, opener_started_at = p_opener_started_at,
    guest_started_at = p_guest_started_at, cancelled = p_cancelled, opener_moves = p_opener_moves, guest_moves = p_guest_moves
  where id = p_id and version = p_version - 1;
  return found;
end $$;

revoke execute on function
  public.friends_challenges_today(text, timestamptz),
  public.free_burst_open(uuid, text, text, timestamptz, text, integer),
  public.free_burst_save(uuid, integer, timestamptz, timestamptz, timestamptz, boolean, jsonb, jsonb)
from public, anon, authenticated;
