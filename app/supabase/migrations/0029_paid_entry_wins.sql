-- Paid entry (ticket 06): a Match takes no fee. A public win burns both entries and earns the winner TXP (match_history.points,
-- 100 per Gema entered, from MatchWon); a private win (a Challenge) pays the winner both entries. The win card and the ticker
-- carry the TXP, and the ticker's payout is what the winning side received: both entries in a private Match, nothing in a public one.
-- A history row carries the TXP its Player won, so the Match list can say "+500 TXP" where the Gemas moved were -5.
-- Functions only, no table change: undo by re-running 0027's definitions of mh_row, win_card and recent_wins.

create or replace function public.mh_row(m public.match_history, pt public.match_parties) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', m.match_key,
    'game', m.game,
    'entry', m.entry,
    'role', pt.role,
    'result', pt.result,
    'delta', pt.delta,
    'txp', case when pt.role = 'player' and pt.result = 'won' and not m.many_seat and not coalesce(m.challenge, false) then coalesce(m.points, 0) else 0 end,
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
  select jsonb_build_object('id', m.match_key, 'game', m.game, 'entry', m.entry, 'winner', pt.account, 'gemas', greatest(pt.delta, 0),
      'txp', case when coalesce(m.challenge, false) then 0 else coalesce(m.points, 0) end)
    || case when m.ride is null then '{}'::jsonb else jsonb_build_object('ride', public.mh_ride(m)) end
  from public.match_history m
  join public.match_parties pt on pt.opener = m.opener and pt.n = m.n and pt.role = 'player' and pt.result = 'won'
    and (not m.many_seat or pt.side = (m.places->0->>'seat')::smallint)
  where m.opener = p_opener and m.n = p_n and m.status = 'settled' and m.kind = 0
$$;

create or replace function public.recent_wins(p_game text, p_since bigint, p_limit integer) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(w order by oa desc, n desc), '[]'::jsonb) from (
    select m.opened_at as oa, m.n, jsonb_build_object(
      'id', m.match_key, 'game', m.game, 'entry', m.entry, 'winner', m.winner,
      'payout', case when m.many_seat then m.entry + coalesce((m.places->0->>'won')::bigint, 0)
        when coalesce(m.challenge, false) then m.entry * 2 else 0 end,
      'txp', case when m.many_seat or coalesce(m.challenge, false) then 0 else coalesce(m.points, 0) end,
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
