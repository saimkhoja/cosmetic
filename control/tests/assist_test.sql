-- QuickSales Assist in the control project (control/migrations/20261219000001_assist.sql): control/tests/run.sh
\set ON_ERROR_STOP 1
\set QUIET 1
\pset tuples_only on
\pset format unaligned
set client_min_messages = notice;

create schema ta;
create function ta.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'FAIL: %', msg; end if; raise notice 'ok - %', msg; end $$;
create function ta.fails(q text, expect text, msg text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm ilike '%' || expect || '%' then raise notice 'ok - % (%)', msg, sqlerrm; return; end if;
    raise exception 'FAIL: % - wrong error: %', msg, sqlerrm;
  end;
  raise exception 'FAIL: % - no error raised', msg;
end $$;
grant usage on schema ta to anon, authenticated, service_role;
grant create on schema ta to service_role;
grant execute on all functions in schema ta to anon, authenticated, service_role;

insert into public.tenants (subdomain, name, supabase_url, anon_key) values
  ('as-one', 'Assist One', 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co', 'sb_publishable_aaaaaaaaaaaaaaaaaaaa'),
  ('as-two', 'Assist Two', 'https://bbbbbbbbbbbbbbbbbbbb.supabase.co', 'sb_publishable_bbbbbbbbbbbbbbbbbbbb');
insert into public.tenants (subdomain, name, supabase_url, anon_key, status) values
  ('as-off', 'Assist Off', 'https://cccccccccccccccccccc.supabase.co', 'sb_publishable_cccccccccccccccccccc', 'suspended');

select ta.ok(public.subdomain_problem('assist') = 'reserved', 'the chat''s own address, assist, is reserved');
select ta.fails($$insert into public.tenants (subdomain, name, supabase_url, anon_key) values ('assist', 'X Co', 'https://x.supabase.co', 'sb_publishable_xxxxxxxxxxxxxxxxxxxx')$$,
  'tenants_subdomain_check', 'no client can take assist');

-- the public and logged-in users of the control project see none of it
set role anon;
select ta.fails($$select * from public.assist_requests$$, 'permission denied', 'the public cannot read change requests');
select ta.fails($$select * from public.assist_monthly$$, 'permission denied', 'the public cannot read the monthly count');
select ta.fails($$select public.assist_add_request('{}'::jsonb)$$, 'permission denied', 'the public cannot add a request');
select ta.fails($$select public.assist_mark_live(array['QS-0001'])$$, 'permission denied', 'the public cannot mark one live');
select ta.fails($$select public.assist_requests_of('as-one')$$, 'permission denied', 'the public cannot list a client''s requests');
reset role;
set role authenticated;
select ta.fails($$select public.assist_save_push('{}'::jsonb)$$, 'permission denied', 'nor can a logged-in user of the control project');
reset role;

set role service_role;
create function ta.add(sub text, n int, uid uuid default '11111111-1111-1111-1111-111111111111') returns json language sql as $$
  select public.assist_add_request(jsonb_build_object('subdomain', sub, 'user_id', uid, 'username', 'raj', 'user_name', 'Raj Patel',
    'role', 'shopadmin', 'shop_name', 'Gombe', 'lang', 'gu', 'summary_en', 'Add a column ' || n, 'summary_client', 'કૉલમ ' || n,
    'original', jsonb_build_array('પહેલો સંદેશ', 'બીજો ' || n), 'tz', 'Africa/Kinshasa'))
$$;

select ta.ok((select (ta.add('as-one', 1))->>'tag' ~ '^QS-\d{4,}$'), 'a request gets a QS- tag');
select ta.ok((select (ta.add('as-one', 2))->>'used' = '2'), 'the second this month is number 2');
select ta.ok((select original = array['પહેલો સંદેશ', 'બીજો 2'] from public.assist_requests where summary_en = 'Add a column 2'),
  'the client''s own words are kept as said, every message of the request');
select ta.ok((select business = 'Assist One' and shop_name = 'Gombe' and month = date_trunc('month', now() at time zone 'Africa/Kinshasa')::date
  from public.assist_requests where summary_en = 'Add a column 2'), 'the business, the shop and the client''s month are saved');
select ta.ok((select (ta.add('as-two', 1))->>'used' = '1'), 'each client counts its own');
select ta.fails($$select ta.add('as-off', 1)$$, 'QS:tenant', 'a switched-off client cannot add requests');
select ta.fails($$select public.assist_add_request(jsonb_build_object('subdomain', 'as-one', 'user_id', gen_random_uuid(), 'username', 'x', 'user_name', 'X',
  'role', 'till', 'lang', 'en', 'summary_en', 'Do it', 'original', '["x"]'::jsonb))$$, 'role', 'only an Admin or a Shop Admin makes requests');

-- the month's count and the limit
select ta.ok((select count(*) = 13 from (select ta.add('as-one', n) from generate_series(3, 15) n) x), 'fifteen requests this month');
select ta.ok((select (ta.add('as-one', 16))->>'used' = '16'), 'past the limit it is still saved, and counted');
select ta.ok((select change_requests = 16 and included = 15 and over_limit = 1 and open = 16 from public.assist_monthly where subdomain = 'as-one'),
  'the monthly view: 16 change requests, 15 included, 1 over');
update public.assist_requests set counted = false where summary_en = 'Add a column 16';
select ta.ok(public.assist_used('as-one', 'Africa/Kinshasa') = 15, 'one marked "not counted" leaves the count');
select ta.ok(public.assist_used('as-one', 'Not/AZone') = 15, 'an unknown time zone counts the UTC month');
insert into public.assist_requests (subdomain, business, user_id, username, user_name, role, lang, summary_en, original, month)
  values ('as-one', 'Assist One', gen_random_uuid(), 'old', 'Old', 'admin', 'en', 'Last month', array['x'], (date_trunc('month', now()) - interval '1 month')::date);
select ta.ok(public.assist_used('as-one', 'UTC') = 15, 'last month''s requests do not count this month');

-- phones and "it's live"
select public.assist_save_push('{"endpoint":"https://fcm.googleapis.com/fcm/send/abc","subdomain":"as-one","user_id":"11111111-1111-1111-1111-111111111111","p256dh":"BPxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","auth":"aaaaaaaaaaaaaaaaaaaaaa","lang":"gu"}');
select public.assist_save_push('{"endpoint":"https://fcm.googleapis.com/fcm/send/abc","subdomain":"as-one","user_id":"11111111-1111-1111-1111-111111111111","p256dh":"BPyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy","auth":"aaaaaaaaaaaaaaaaaaaaaa","lang":"gu"}');
select ta.ok((select count(*) = 1 and min(p256dh) like 'BPy%' from public.assist_push), 'the same phone subscribing again replaces its keys');
select ta.fails($$select public.assist_save_push('{"endpoint":"http://evil.test/x","subdomain":"as-one","user_id":"11111111-1111-1111-1111-111111111111","p256dh":"BPxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","auth":"aaaaaaaaaaaaaaaaaaaaaa"}')$$,
  'assist_push_endpoint_check', 'only https push addresses');

create temp table live as select public.assist_mark_live(array[(select tag from public.assist_requests where subdomain = 'as-one' and summary_en = 'Add a column 1'), 'qs-9999']) j;
grant all on live to service_role;
select ta.ok((select json_array_length(j) = 1 and j->0->>'summary_client' = 'કૉલમ 1' and json_array_length(j->0->'push') = 1 and j->0->'push'->0->>'lang' = 'gu' from live),
  'marking live returns the request and the phones of the person who asked (unknown tags are skipped)');
select ta.ok((select status = 'live' and live_at is not null from public.assist_requests where subdomain = 'as-one' and summary_en = 'Add a column 1'), 'the request is live');
select ta.ok((select json_array_length(public.assist_mark_live(array[(select tag from public.assist_requests where subdomain = 'as-one' and summary_en = 'Add a column 1')])) = 0),
  'marking it live again tells nobody twice');
select ta.ok((select json_array_length(public.assist_mark_live(array[lower((select tag from public.assist_requests where summary_en = 'Add a column 2'))])) = 1),
  'a tag in small letters works too');

-- where a client's requests stand, for the chat ("is QS-0001 live?")
select ta.ok((select j->0->>'summary' = 'Last month' and json_array_length(j) = 17 from (select public.assist_requests_of('as-one') j) x),
  'a client''s requests, newest first');
select ta.ok((select r->>'status' = 'live' and r->>'live_since' is not null and r->>'shop' = 'Gombe' and r->>'asked_by' = 'Raj Patel'
  from json_array_elements(public.assist_requests_of('as-one')) r where r->>'summary' = 'Add a column 1'), 'a live request says since when');
select ta.ok((select bool_and(r->>'summary' not like '%' || 'as-two' || '%') and count(*) = 3 from json_array_elements(public.assist_requests_of('as-one', 3)) r), 'only that client''s, up to the number asked');
select ta.ok((select json_array_length(public.assist_requests_of('as-two')) = 1 and json_array_length(public.assist_requests_of('nobody')) = 0), 'another client sees only its own; an unknown one sees none');
select public.assist_drop_push('https://fcm.googleapis.com/fcm/send/abc', gen_random_uuid());
select ta.ok((select count(*) = 1 from public.assist_push), 'someone else cannot turn off a phone');
select public.assist_drop_push('https://fcm.googleapis.com/fcm/send/abc', '11111111-1111-1111-1111-111111111111');
select ta.ok((select count(*) = 0 from public.assist_push), 'its own user can');

-- spoken answers: counted per client per month, up to the limit; a failed one is given back
select ta.ok((select (public.assist_speak_use('as-two', 'Africa/Kinshasa', 2)->>'ok')::boolean and (public.assist_speak_use('as-two', 'Africa/Kinshasa', 2)->>'used')::int = 2), 'two spoken answers within a limit of 2');
select ta.ok((select public.assist_speak_use('as-two', 'Africa/Kinshasa', 2)::jsonb = '{"ok": false, "used": 2, "limit": 2}'::jsonb), 'the third is refused, and not counted');
select public.assist_speak_undo('as-two', 'Africa/Kinshasa');
select ta.ok((select (public.assist_speak_use('as-two', 'Africa/Kinshasa', 2)->>'ok')::boolean), 'one that failed is given back');
select ta.ok((select (public.assist_speak_use('as-one', 'Africa/Kinshasa', 2)->>'used')::int = 1), 'each client has its own count');

-- the daily allowance of messages
select ta.ok(public.assist_use('as-two', 2) and public.assist_use('as-two', 2) and not public.assist_use('as-two', 2), 'the third message of a day over a limit of 2 is refused');
reset role;

delete from public.tenants where subdomain like 'as-%';
select ta.ok((select count(*) = 0 from public.assist_requests where subdomain like 'as-%'), 'a deleted client takes its requests with it');
drop schema ta cascade;

\echo 'assist: all tests passed'
