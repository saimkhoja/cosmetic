-- QuickSales Assist (QS Intelligence): spoken answers. The app reads a short summary of an answer aloud (Sarvam AI
-- text to speech): by itself after a question asked by voice, or when the client taps Listen. Each spoken answer is
-- counted per client per month, in the client's time zone, and stops at a monthly limit (the assist function's
-- ASSIST_SPEECH_MONTHLY, default 200); after that the answers stay text only until the next month. The phone keeps
-- the sound of each answer, so playing it again is not counted. Only the assist function (service_role) calls it.

create table public.assist_speech (
  subdomain text not null references public.tenants(subdomain) on update cascade on delete cascade,
  month     date not null,
  spoken    int  not null default 0,
  primary key (subdomain, month)
);
revoke all on public.assist_speech from anon, authenticated;
grant select, insert, update, delete on public.assist_speech to service_role;
alter table public.assist_speech enable row level security;

-- one more spoken answer for this client this month, if the limit allows it: {ok, used, limit}
create function public.assist_speak_use(p_subdomain text, p_tz text, p_limit int) returns json
language plpgsql security definer set search_path = public, pg_temp as $$
declare m date := public.assist_month_of(p_tz); n int;
begin
  select spoken into n from public.assist_speech where subdomain = p_subdomain and month = m for update;
  if coalesce(n, 0) >= p_limit then return json_build_object('ok', false, 'used', coalesce(n, 0), 'limit', p_limit); end if;
  insert into public.assist_speech (subdomain, month, spoken) values (p_subdomain, m, 1)
  on conflict (subdomain, month) do update set spoken = public.assist_speech.spoken + 1
  returning spoken into n;
  return json_build_object('ok', true, 'used', n, 'limit', p_limit);
end $$;

-- a spoken answer that could not be made (the speech service failed) is not counted
create function public.assist_speak_undo(p_subdomain text, p_tz text) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.assist_speech set spoken = greatest(spoken - 1, 0) where subdomain = p_subdomain and month = public.assist_month_of(p_tz)
$$;

revoke execute on function public.assist_speak_use(text, text, int), public.assist_speak_undo(text, text) from public, anon, authenticated;
grant execute on function public.assist_speak_use(text, text, int), public.assist_speak_undo(text, text) to service_role;
