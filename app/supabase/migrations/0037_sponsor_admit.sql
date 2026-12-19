-- An admission's limit checks in one call and one transaction (runtime-perf 02). The server used to make up to six sponsor_take calls
-- one after another and refund the earlier takes when a later one refused, so a crash in between left counters taken. Here a refusal
-- rolls back every take. Each check and take is sponsor_take itself (0011), so the window and max rules are unchanged.
--
-- p_checks: [{key, max, window_ms, code}] refuses with code when the window's count is already at max; nothing is taken.
-- p_takes:  [{key, cost, max, window_ms, code}] taken in array order; the first that does not fit refuses with its code.
-- Rows are locked in array order and held to the end of the call, so the caller puts the row every admission shares ("global") last.
-- Returns null when admitted, else the refusing code. Additive: sponsor_take stays as it is.
-- A refusal leaves no window behind either: the old refund kept a zero-count window started at the refused attempt, so a later window
-- now starts at the next admission that is taken instead.
create function public.sponsor_admit(p_checks jsonb, p_takes jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare
  c jsonb;
  refused text;
begin
  for c in select value from jsonb_array_elements(coalesce(p_checks, '[]')) with ordinality order by ordinality loop
    if public.sponsor_take(c->>'key', 0, null, (c->>'window_ms')::bigint) >= (c->>'max')::bigint then
      return c->>'code';
    end if;
  end loop;
  begin
    for c in select value from jsonb_array_elements(coalesce(p_takes, '[]')) with ordinality order by ordinality loop
      if public.sponsor_take(c->>'key', (c->>'cost')::bigint, (c->>'max')::bigint, (c->>'window_ms')::bigint) < 0 then
        refused := c->>'code';
        raise exception 'sponsor admission refused' using errcode = 'SP001';
      end if;
    end loop;
  exception when sqlstate 'SP001' then
    return refused;
  end;
  return null;
end $$;

revoke all on function public.sponsor_admit(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.sponsor_admit(jsonb, jsonb) to service_role;
