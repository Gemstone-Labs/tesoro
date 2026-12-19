-- History reads leave out the Games a build does not show in SQL, so an Account's history is one read (runtime-perf 01).
-- Each function gains one trailing argument with a null default, so a call without it reads as before. Postgres cannot
-- pick between the old signature and the new one, so the old one is dropped in the same transaction. Safe to run twice.
-- Apply this before the app that passes the new arguments.

drop function if exists public.history_page(text, integer, integer, text);

-- One page of an Account's finished Matches (played and funded), newest first, optionally one Game. Page is 1-based and clamped.
-- p_hidden: Games left out of the rows, the total and the page count. A row with no Game stays.
create or replace function public.history_page(p_account text, p_page integer, p_size integer, p_game text default null, p_hidden text[] default null) returns jsonb
language plpgsql stable as $$
declare
  total integer;
  pages integer;
  pg integer;
  rows_json jsonb;
begin
  select count(*) into total
  from public.match_parties pt join public.match_history m using (opener, n)
  where pt.account = p_account and m.status in ('settled', 'refunded') and (p_game is null or m.game = p_game)
    and (p_hidden is null or m.game is null or m.game <> all(p_hidden));
  pages := greatest(1, ceil(total::numeric / greatest(p_size, 1))::integer);
  pg := least(greatest(1, coalesce(p_page, 1)), pages);
  select coalesce(jsonb_agg(public.mh_row(x.mm, x.pp) order by (x.mm).opened_at desc, (x.mm).n desc, (x.pp).role), '[]'::jsonb) into rows_json
  from (
    select m as mm, pt as pp
    from public.match_parties pt join public.match_history m on m.opener = pt.opener and m.n = pt.n
    where pt.account = p_account and m.status in ('settled', 'refunded') and (p_game is null or m.game = p_game)
      and (p_hidden is null or m.game is null or m.game <> all(p_hidden))
    order by m.opened_at desc, m.n desc, pt.role
    limit p_size offset (pg - 1) * p_size
  ) x;
  return jsonb_build_object('rows', rows_json, 'page', pg, 'pages', pages, 'total', total);
end $$;

drop function if exists public.recent_wins(text, bigint, integer);

-- The newest settled Matches with a winner (0029's body). p_games: only these Games, so a row of a program the build does not
-- know is left out too; null reads every Game.
create or replace function public.recent_wins(p_game text, p_since bigint, p_limit integer, p_games text[] default null) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(w order by oa desc, n desc), '[]'::jsonb) from (
    select m.opened_at as oa, m.n, jsonb_build_object(
      'id', m.match_key, 'game', m.game, 'entry', m.entry, 'winner', m.winner,
      'payout', case
        when m.paid_entry then case when m.challenge then m.entry * 2 else 0 end
        when m.many_seat then m.entry + coalesce((m.places->0->>'won')::bigint, 0)
        else m.entry * 2 - coalesce(m.platform_fee, 0) - coalesce(m.studio_fee, 0) - coalesce(m.leaderboard_fee, 0) end,
      'txp', case when m.paid_entry and not coalesce(m.challenge, false) then coalesce(m.points, 0) else 0 end,
      'scores', case when m.scores is null then null when m.winner_side = 0 then m.scores
        else jsonb_build_array(m.scores->1, m.scores->0) end,
      'at', (extract(epoch from m.opened_at) * 1000)::bigint) as w
    from public.match_history m
    where m.status = 'settled' and m.kind = 0 and m.winner is not null
      and (p_game is null or m.game = p_game)
      and (p_games is null or m.game = any(p_games))
      and (p_since is null or m.opened_at >= to_timestamp(p_since / 1000.0))
    order by m.opened_at desc, m.n desc
    limit p_limit
  ) s
$$;

revoke all on function public.history_page(text, integer, integer, text, text[]), public.recent_wins(text, bigint, integer, text[])
  from public, anon, authenticated;
