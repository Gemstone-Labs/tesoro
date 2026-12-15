-- Free Challenges (product backlog 03): Block Burst between two Friends with no entry. Nothing here is a Match:
-- no Match key, no Gemas, no TXP, no history event and no prize chance. The Friends API (service role) writes it.
create table public.free_burst (
  id uuid primary key,
  opener text not null,
  guest text not null check (guest <> opener),
  created bigint not null,
  version integer not null,
  seed text not null,
  accepted bigint not null,
  starts jsonb not null,
  cancelled boolean not null,
  logs jsonb not null
);
create index free_burst_opener on public.free_burst (opener, created);
create index free_burst_guest on public.free_burst (guest, created);
alter table public.free_burst enable row level security;
revoke all on public.free_burst from public, anon, authenticated;
grant select on public.free_burst to service_role;

-- Paid (friend_challenges) and free Challenges share one cap: how many either kind `p_from` opened in the day up to `p_now`.
-- Callers hold friends_lock, which includes the opener, so two Challenges from one opener cannot both pass the cap.
create function public.friends_challenges_today(p_from text, p_now timestamptz) returns bigint language sql stable as $$
  select (select count(*) from public.friend_challenges where from_account = p_from and created_at > p_now - interval '1 day')
       + (select count(*) from public.free_burst where opener = p_from and created > (extract(epoch from p_now) * 1000)::bigint - 86400000)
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

-- Result: created | exists (the id is taken: a retried invite) | not-friends | too-many.
create function public.free_burst_invite(p_id uuid, p_opener text, p_guest text, p_created bigint, p_seed text, p_max integer)
returns text language plpgsql as $$
begin
  perform public.friends_lock(p_opener, p_guest);
  if exists (select 1 from public.free_burst where id = p_id) then return 'exists'; end if;
  if not public.friends_are(p_opener, p_guest) then return 'not-friends'; end if;
  if public.friends_challenges_today(p_opener, to_timestamp(p_created / 1000.0)) >= p_max then
    return 'too-many';
  end if;
  insert into public.free_burst (id, opener, guest, created, version, seed, accepted, starts, cancelled, logs)
  values (p_id, p_opener, p_guest, p_created, 0, p_seed, 0, '[0,0]'::jsonb, false, '[[],[]]'::jsonb);
  return 'created';
end $$;

-- Writes the row only over version p_version - 1. Accepting (accepted goes from 0) also needs the pair to still be Friends,
-- under the same lock as friend removal; an accepted Challenge can still be played even if one removes the other.
-- Each Player's 90 seconds start on their own Play (starts = [opener, guest] epoch ms, 0 until then).
create function public.free_burst_save(p_id uuid, p_version integer, p_accepted bigint, p_starts jsonb, p_cancelled boolean, p_logs jsonb)
returns boolean language plpgsql as $$
declare
  cur public.free_burst;
begin
  select * into cur from public.free_burst where id = p_id;
  if not found then return false; end if;
  if cur.accepted = 0 and p_accepted <> 0 then
    perform public.friends_lock(cur.opener, cur.guest);
    if not public.friends_are(cur.opener, cur.guest) then return false; end if;
  end if;
  update public.free_burst set version = p_version, accepted = p_accepted, starts = p_starts, cancelled = p_cancelled, logs = p_logs
  where id = p_id and version = p_version - 1;
  return found;
end $$;

revoke execute on function public.friends_challenges_today(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.free_burst_invite(uuid, text, text, bigint, text, integer) from public, anon, authenticated;
revoke execute on function public.free_burst_save(uuid, integer, bigint, jsonb, boolean, jsonb) from public, anon, authenticated;
