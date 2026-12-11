-- Paid entry (ticket 04c): a Railcar ride burns every entry (1 Gema each) and pays TXP to its places: 50 per Gema aboard split
-- 60/25/15 (70/30, or all with one Jumper), leftover to first place. core's ManySeatSettled names each place with its TXP;
-- the history keeps it in match_history.places ({ place, seat, player, txp }) and each seat's row says what it did.
-- A seat's Gemas moved is -entry (burned) on a placed ride and 0 on a refund; no Backing, so no backer or funder rows.
-- 0029 left Railcar rows at 0 TXP and the ticker paying `entry + places`: Railcar rows now carry the places' TXP, no Gemas won.
-- Functions only, no table change: undo by re-running 0029's mh_row, win_card and recent_wins and 0027's mh_rebuild_seats.

create or replace function public.mh_rebuild_seats(o text, k bigint) returns void
language plpgsql as $$
declare
  m public.match_history;
  s jsonb;
  pl jsonb;
  first_place jsonb;
begin
  select * into m from public.match_history where opener = o and n = k for update;
  if not found or not m.many_seat then
    return;
  end if;
  delete from public.match_parties where opener = o and n = k;
  if m.kind is null then
    return;
  end if;
  if m.kind in (4, 5, 6) then
    if m.ride is not null then
      for s in select * from jsonb_array_elements(m.ride->'seats') loop
        insert into public.match_parties (opener, n, account, role, side, result, delta, ride)
        values (o, k, s->>'player', 'player', (s->>'seat')::smallint, 'refunded', 0, '{"kind":"refund"}');
      end loop;
    else
      insert into public.match_parties (opener, n, account, role, side, result, delta, ride)
      select distinct on (seat) o, k, recipient, 'funder', seat, 'refunded', 0, '{"kind":"refund"}'::jsonb
      from (
        select (l->>'seat')::smallint as seat, l->>'recipient' as recipient
        from public.match_events e, jsonb_array_elements(coalesce(e.payload->'seat_lines', '[]'::jsonb)) l
        where e.opener = o and e.n = k and e.type = 'chunk' and (l->>'purpose')::integer in (3, 5)
      ) lines
      order by seat
      on conflict do nothing;
    end if;
    return;
  end if;
  if m.kind <> 0 or m.ride is null or m.places is null then
    return;
  end if;
  first_place := (select x.value from jsonb_array_elements(m.places) x where (x.value->>'place')::integer = 1 limit 1);
  update public.match_history set winner = first_place->>'player', points = (first_place->>'txp')::bigint where opener = o and n = k;
  for s in select * from jsonb_array_elements(m.ride->'seats') loop
    pl := (select x.value from jsonb_array_elements(m.places) x where (x.value->>'seat')::integer = (s->>'seat')::integer limit 1);
    if pl is not null then
      insert into public.match_parties (opener, n, account, role, side, result, delta, ride)
      values (o, k, s->>'player', 'player', (s->>'seat')::smallint, 'won', -m.entry,
        jsonb_build_object('kind', 'place', 'place', (pl->>'place')::integer, 'jumpMs', (s->>'jumpMs')::integer, 'txp', (pl->>'txp')::bigint));
    elsif (s->>'order')::integer <> 0 then
      insert into public.match_parties (opener, n, account, role, side, result, delta, ride)
      values (o, k, s->>'player', 'player', (s->>'seat')::smallint, 'lost', -m.entry,
        jsonb_build_object('kind', 'early', 'jumpMs', (s->>'jumpMs')::integer));
    else
      insert into public.match_parties (opener, n, account, role, side, result, delta, ride)
      values (o, k, s->>'player', 'player', (s->>'seat')::smallint, 'lost', -m.entry, '{"kind":"aboard"}'::jsonb);
    end if;
  end loop;
end $$;

create or replace function public.mh_row(m public.match_history, pt public.match_parties) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', m.match_key,
    'game', m.game,
    'entry', m.entry,
    'role', pt.role,
    'result', pt.result,
    'delta', pt.delta,
    'txp', case
      when m.many_seat then coalesce((pt.ride->>'txp')::bigint, 0)
      when pt.role = 'player' and pt.result = 'won' and not coalesce(m.challenge, false) then coalesce(m.points, 0)
      else 0 end,
    'backing', case when pt.backing_other is null then null
      else jsonb_build_object('other', pt.backing_other, 'shareBps', coalesce(pt.share_bps, 0)) end,
    'scores', case when m.scores is null then null
      when pt.side = 0 then m.scores else jsonb_build_array(m.scores->1, m.scores->0) end,
    'opp', case when m.many_seat then null when pt.side = 0 then m.b_player else m.a_player end,
    'at', (extract(epoch from m.opened_at) * 1000)::bigint,
    'asset', case when m.game = 'trading-duel' then m.asset else null end,
    'backerDelta', case when pt.role = 'player' and pt.backing_other is not null then
      (select b.delta from public.match_parties b where b.opener = pt.opener and b.n = pt.n and b.role = 'backer' and b.side = pt.side limit 1) else null end
  ) || case when not m.many_seat then '{}'::jsonb
    else jsonb_build_object('ride', jsonb_build_object('seated', coalesce(jsonb_array_length(m.ride->'seats'),
      (select count(distinct x.side) from public.match_parties x where x.opener = m.opener and x.n = m.n)::integer)) || coalesce(pt.ride, '{}'::jsonb)) end
$$;

create or replace function public.win_card(p_opener text, p_n bigint) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', m.match_key, 'game', m.game, 'entry', m.entry, 'winner', pt.account,
      'gemas', case when m.many_seat then 0 else greatest(pt.delta, 0) end,
      'txp', case when m.many_seat then coalesce((pt.ride->>'txp')::bigint, 0)
        when coalesce(m.challenge, false) then 0 else coalesce(m.points, 0) end)
    || case when m.ride is null then '{}'::jsonb else jsonb_build_object('ride', public.mh_ride(m)) end
  from public.match_history m
  join public.match_parties pt on pt.opener = m.opener and pt.n = m.n and pt.role = 'player' and pt.result = 'won'
    and (not m.many_seat or pt.side = (select (x.value->>'seat')::smallint from jsonb_array_elements(m.places) x where (x.value->>'place')::integer = 1 limit 1))
  where m.opener = p_opener and m.n = p_n and m.status = 'settled' and m.kind = 0
$$;

create or replace function public.recent_wins(p_game text, p_since bigint, p_limit integer) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(w order by oa desc, n desc), '[]'::jsonb) from (
    select m.opened_at as oa, m.n, jsonb_build_object(
      'id', m.match_key, 'game', m.game, 'entry', m.entry, 'winner', m.winner,
      'payout', case when m.many_seat then 0 when coalesce(m.challenge, false) then m.entry * 2 else 0 end,
      'txp', case when m.many_seat then coalesce(m.points, 0)
        when coalesce(m.challenge, false) then 0 else coalesce(m.points, 0) end,
      'scores', case when m.scores is null then null when m.winner_side = 0 then m.scores
        else jsonb_build_array(m.scores->1, m.scores->0) end,
      'at', (extract(epoch from m.opened_at) * 1000)::bigint) as w
    from public.match_history m
    where m.status = 'settled' and m.kind = 0 and m.winner is not null
      and (p_game is null or m.game = p_game)
      and (p_since is null or m.opened_at >= to_timestamp(p_since / 1000.0))
    order by m.opened_at desc, m.n desc
    limit p_limit
  ) s
$$;
