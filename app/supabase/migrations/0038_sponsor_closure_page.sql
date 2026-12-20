-- The seeded holds in key order, one page after `p_after` (runtime-perf 02). Before refusing an admission on a tight float, the server
-- walks every hold with its own cursor and releases the closed ones (compare-and-delete by generation, sponsor_release_closed in 0019).
-- A read only: no lock and no write, so concurrent walks never skip each other's holds, unlike the shared closure_checked_at rotation.
-- Additive: sponsor_closure_candidates (0019) stays.
create function public.sponsor_closure_page(p_after text, p_limit integer default 50)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', h.key, 'generation', h.generation,
      'seed', jsonb_build_object('kind', h.seed_kind, 'account', h.seed_account, 'n', h.seed_n::text)) order by h.key), '[]')
  from (
    select key, generation, seed_kind, seed_account, seed_n from public.sponsor_hold
    where seed_kind is not null and (p_after is null or key > p_after)
    order by key limit greatest(1, least(p_limit, 100))
  ) h;
$$;

revoke all on function public.sponsor_closure_page(text, integer) from public, anon, authenticated;
grant execute on function public.sponsor_closure_page(text, integer) to service_role;
