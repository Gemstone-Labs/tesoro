-- Everything held for exits, summed by the database (runtime-perf 02). The server used to select every sponsor_hold row and
-- sum them itself, which PostgREST caps at the project's max-rows: past the cap the total came out low and admissions could
-- spend the float the exits need. Additive: nothing else changes.
create function public.sponsor_held()
returns bigint language sql stable security definer set search_path = public as $$
  select coalesce(sum(lamports), 0)::bigint from public.sponsor_hold;
$$;

revoke all on function public.sponsor_held() from public, anon, authenticated;
grant execute on function public.sponsor_held() to service_role;
