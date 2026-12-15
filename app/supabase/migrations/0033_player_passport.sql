-- Player Passport (product backlog ticket 05): a Player's public record, derived on every read from the settled history.
-- Nothing is stored, so a rebuilt or re-ingested history gives the same record and the first-win achievement can be earned once.
-- It counts the Matches the Player played that had an opponent (a Queue Match, a Challenge, a Railcar ride with another rider) and settled or refunded.
-- A refund or a void is "refunded", never a loss. It reads results only: no scores, hands, boards or moves, and no Gemas, TXP or odds.

create function public.player_passport(p_account text, p_games text[]) returns jsonb
language sql stable as $$
  with played as (
    select m.opener, m.n, m.match_key, m.game, m.opened_at,
      case
        when m.status = 'refunded' or pt.result in ('refunded', 'no-show') then 'refunded'
        else pt.result
      end as outcome,
      case when m.many_seat then null when pt.side = 0 then m.b_player else m.a_player end as opp
    from public.match_parties pt
    join public.match_history m on m.opener = pt.opener and m.n = pt.n
    where pt.account = p_account and pt.role = 'player'
      and m.status in ('settled', 'refunded')
      and m.game = any (p_games)
      and case when m.many_seat
        then (select count(*) from public.match_parties o where o.opener = m.opener and o.n = m.n and o.role = 'player') > 1
        else m.a_player is not null and m.b_player is not null end
  ),
  per_game as (
    select game,
      count(*) filter (where outcome in ('won', 'lost', 'draw')) as played,
      count(*) filter (where outcome = 'won') as won,
      count(*) filter (where outcome = 'lost') as lost,
      count(*) filter (where outcome = 'draw') as draw,
      count(*) filter (where outcome = 'refunded') as refunded
    from played group by game
  ),
  first_win as (
    select * from played where outcome = 'won' order by opened_at, n limit 1
  )
  select jsonb_build_object(
    'account', p_account,
    'played', coalesce((select sum(played) from per_game), 0)::integer,
    'won', coalesce((select sum(won) from per_game), 0)::integer,
    'lost', coalesce((select sum(lost) from per_game), 0)::integer,
    'draw', coalesce((select sum(draw) from per_game), 0)::integer,
    'refunded', coalesce((select sum(refunded) from per_game), 0)::integer,
    'games', coalesce((select jsonb_agg(jsonb_build_object('game', game, 'played', played, 'won', won, 'lost', lost, 'draw', draw, 'refunded', refunded) order by played desc, game) from per_game), '[]'::jsonb),
    'firstWin', (select jsonb_build_object('id', match_key, 'game', game, 'opp', opp, 'at', (extract(epoch from opened_at) * 1000)::bigint) from first_win),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('id', match_key, 'game', game, 'result', outcome, 'opp', opp, 'at', (extract(epoch from opened_at) * 1000)::bigint) order by opened_at desc, n desc)
      from (select * from played order by opened_at desc, n desc limit 10) r), '[]'::jsonb)
  )
$$;

revoke all on function public.player_passport(text, text[]) from public, anon, authenticated;
