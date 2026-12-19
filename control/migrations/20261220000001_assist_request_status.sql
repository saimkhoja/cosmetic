-- QuickSales Assist: the chat can tell a client where their change requests stand ("is QS-0001 live?").
-- assist_requests_of gives one client's latest requests (tag, summary, status, dates) to the assist Edge Function,
-- which shows them to the AI read only. Only that function (service_role) can call it. It changes no data.

create function public.assist_requests_of(p_subdomain text, p_limit int default 30) returns json
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(json_agg(json_build_object('tag', r.tag, 'shop', r.shop_name, 'asked_by', r.user_name, 'summary', r.summary_en,
      'status', r.status, 'asked_on', r.created_at, 'live_since', r.live_at) order by r.id desc), '[]'::json)
  from (select * from assist_requests where subdomain = p_subdomain order by id desc limit least(greatest(coalesce(p_limit, 30), 1), 100)) r
$$;

revoke execute on function public.assist_requests_of(text, int) from public, anon, authenticated;
grant execute on function public.assist_requests_of(text, int) to service_role;
