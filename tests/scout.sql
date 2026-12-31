-- Private Scout schedules and per-watch consent. Run in a disposable cluster.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.scout(ns text,ticket text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('auth',ns,ticket,
    ('{"op":"radar","action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb
      ||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.job(ns text,item text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT row FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) row
    WHERE row->>'id'=item
$$;
CREATE FUNCTION pg_temp.send_result(ns text,job jsonb,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-finish',ns,job->>'id',
    (jsonb_build_object('token',job->'token')||payload)::text)->>'value'
$$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  add_req jsonb := '{"expected":{"tenant":"default","username":"owner"},
    "topic":"Toyota Camry","query":"Toyota Camry","source":"I want a Toyota Camry.","chat":"sample"}';
  article jsonb := '{"title":"Camry 2018","url":"https://auto.drom.ru/moscow/toyota/camry/12345678.html",
    "site":"auto.drom.ru","excerpt":"2018 Camry in Moscow","reason":"Matches Toyota Camry"}';
  second jsonb := '{"title":"Camry 2020","url":"https://cars.motors.ru/toyota/234",
    "site":"cars.motors.ru","excerpt":"Used car"}';
  third jsonb := '{"title":"Camry 2021","url":"https://cars.motors.ru/toyota/256",
    "site":"cars.motors.ru","excerpt":"New listing"}';
  schedule jsonb := '{"action":"scout","enabled":true,"hour":23}';
  profile jsonb; bad jsonb; bundle jsonb; job jsonb; prior jsonb;
  web jsonb; vote jsonb; later jsonb; hint jsonb; item text; hint_id text; fresh text;
  tz text := CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') BETWEEN 6 AND 17
                  THEN 'UTC' ELSE 'Etc/GMT+12' END;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/sample',
    jsonb_build_object('role','user','content',add_req->'source')::text||chr(10));
  PERFORM public.ratchet('append',ns,'sessions/other','{}'||chr(10));
  profile := pg_temp.scout(ns,ticket);
  schedule := schedule||jsonb_build_object('zone',tz,'revision',profile->'revision');
  ASSERT pg_temp.scout(ns,ticket,schedule) ? 'error'; -- Requires Radar consent first.
  profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','enable','revision',profile->'revision'));
  ASSERT public.ratchet('radar-add',ns,ticket,(add_req||jsonb_build_object(
    'revision',profile->'revision'))::text)->>'value'='added';
  profile := pg_temp.scout(ns,ticket);
  item := profile#>>'{items,0,id}';
  web := jsonb_build_object('action','web','enabled',true,'item',item,'revision',profile->'revision');
  profile := pg_temp.scout(ns,ticket,web);
  prior := pg_temp.job(ns,item);
  ASSERT prior @> '{"web":true,"scout":false}';
  ASSERT public.ratchet('radar-check',ns,item,prior->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,prior,article)='skipped'; -- No implicit expansion.
  schedule := schedule||jsonb_build_object('revision',profile->'revision');
  FOR bad IN SELECT * FROM jsonb_array_elements('[{"hour":-1},{"hour":24},{"hour":"8"},{"hour":1.5},
    {"zone":"No/Zone"},{"zone":""},{"zone":"UTC+1"},{"zone":null},{"enabled":1},
    {"expected":{"tenant":"other","username":"owner"}},{"item":"some"},{"revision":"stale"}]')
  LOOP
    ASSERT pg_temp.scout(ns,ticket,schedule||bad) ? 'error';
  END LOOP;
  ASSERT pg_temp.scout(ns,ticket,schedule-'hour') ? 'error';
  ASSERT pg_temp.scout(ns,ticket,schedule-'zone') ? 'error';
  profile := pg_temp.scout(ns,ticket,schedule);
  ASSERT profile @> '{"scout":true,"hour":23,"items":[{"scout":true,"web":true,"bundle":false}]}';
  ASSERT (profile->>'nextRun')::bigint > extract(epoch FROM clock_timestamp())*1000;
  ASSERT profile->'nextRun'=profile#>'{items,0,nextRun}';
  ASSERT pg_temp.send_result(ns,prior,article)='skipped';
  ASSERT pg_temp.job(ns,item) IS NULL; -- No 15 minute fallback.
  ASSERT pg_temp.scout(ns,ticket,schedule) ? 'error';
  schedule := schedule||jsonb_build_object('hour',0,'revision',profile->'revision');
  profile := pg_temp.scout(ns,ticket,schedule);
  job := pg_temp.job(ns,item);
  ASSERT job @> '{"query":"toyota camry","web":true,"scout":true}';
  ASSERT (profile->>'nextRun')::bigint <= extract(epoch FROM clock_timestamp())*1000;
  ASSERT job->'token'<>prior->'token' AND position(job->>'token' IN profile::text)=0;
  ASSERT pg_temp.send_result(ns,job,article)='skipped';
  ASSERT public.ratchet('radar-check',ns,item,job->>'token')->>'value'='allowed';
  ASSERT public.ratchet('radar-check',ns,item,job->>'token')->>'value'='skipped';
  ASSERT pg_temp.job(ns,item) IS NULL;
  bundle := article||jsonb_build_object('alternatives',jsonb_build_array(second,third));
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"site":"drom.ru"},{"url":"http://auto.drom.ru/"},{"url":"https://auto.drom.ru:8123/"},
    {"url":"https://name@auto.drom.ru/"},{"url":"https://auto.drom.ru/x#x"},
    {"site":"localhost","url":"https://localhost/"},{"site":"a.local","url":"https://a.local/"},
    {"site":"127.0.0.1","url":"https://127.0.0.1/"},{"site":"-bad.ru","url":"https://-bad.ru/"},
    {"url":"https://auto.drom.ru/x y"},{"url":"https://auto.drom.ru/\\x"},
    {"site":"cars.motors.ru","url":"https://cars.motors.ru/x%0D"},
    {"site":"cars.motors.ru","url":"https://cars.motors.ru/x/../y"},
    {"site":"cars.motors.ru","url":"https://cars.motors.ru/account?x=y"},
    {"site":"cars.motors.ru","url":"https://cars.motors.ru/admin"},
    {"site":"cars.motors.ru","url":"https://cars.motors.ru/page#x"},
    {"site":"cars.motors.ru","url":"https://cars.motors.ru/link\\x"},
    {"url":"https://auto.drom.ru/moscow/toyota/camry/123.html"},{"site":"UP.ru","url":"https://UP.ru/"},{"site":"a.b..com"},
    {"site":"news.google.com","url":"https://news.google.com/other"},
    {"url":"https://auto.drom.ru/x?x"},{"url":"https://auto.drom.ru/x/../y"},
    {"title":""},{"excerpt":null},{"unexpected":0}]')
  LOOP
    ASSERT pg_temp.send_result(ns,job,bundle||bad)='skipped',bad::text;
    ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object(
      'alternatives',jsonb_build_array((article-'reason')||'{"url":"https://auto.drom.ru/moscow/toyota/camry/12345679.html"}'||bad)))='skipped';
  END LOOP;
  FOR bad IN SELECT * FROM jsonb_array_elements('[{},null,[1],[""],[null]]') LOOP
    ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object('alternatives',bad))='skipped';
  END LOOP;
  ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object(
    'alternatives',jsonb_build_array(second,third,second)))='skipped';
  ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object(
    'alternatives',jsonb_build_array(article-'reason')))='skipped';
  ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object(
    'alternatives',jsonb_build_array(second,second)))='skipped';
  ASSERT pg_temp.send_result(ns,job,bundle)='found';
  ASSERT pg_temp.send_result(ns,job,bundle)='skipped';
  profile := pg_temp.scout(ns,ticket);
  ASSERT profile->'items'->0 @> bundle AND profile @>
    '{"nextRun":0,"items":[{"seen":false,"bundle":true,"nextRun":0}]}';
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision','enabled',false));
  ASSERT profile @> '{"scout":false,"nextRun":0,"items":[{"web":true,"scout":false,"bundle":true}]}';
  ASSERT profile->'items'->0 @> bundle AND profile->>'zone'=tz;
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision'));
  UPDATE ratchet_private.radar_items SET scout_checked_at=now()-interval '1 day',
    scout_attempt_at=now()-interval '1 day' WHERE id=item::uuid;
  ASSERT pg_temp.job(ns,item) IS NULL; -- Never overwrite unread.
  profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','seen','item',item,'revision',profile->'revision'));
  job := pg_temp.job(ns,item);
  ASSERT job->'exclude' ?& ARRAY[article->>'url',second->>'url',third->>'url'];
  ASSERT public.ratchet('radar-check',ns,item,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,second||'{"reason":"Repeated alternate"}')='checked';
  ASSERT pg_temp.job(ns,item) IS NULL;
  profile := pg_temp.scout(ns,ticket);
  ASSERT profile->'items'->0 @> bundle;
  ASSERT (profile->>'nextRun')::bigint>extract(epoch FROM clock_timestamp())*1000;
  vote := jsonb_build_object('action','vote','item',item,'url',article->'url',
    'useful',true,'revision',profile->'revision');
  profile := pg_temp.scout(ns,ticket,vote);
  ASSERT profile @> '{"items":[{"rated":1,"lastVote":1,"status":"watching","bundle":false,"alternatives":[]}]}';
  ASSERT pg_temp.job(ns,item) IS NULL; -- A vote cannot spend another daily search.

  -- The original per-topic permission only applies to one exact phrase.
  UPDATE ratchet_private.radar_items SET scout_checked_at=now()-interval '1 day',
    scout_attempt_at=now()-interval '1 day' WHERE id=item::uuid;
  job := pg_temp.job(ns,item);
  ASSERT job->'history'->0 @> '{"query":"toyota camry","vote":1}';
  ASSERT job->'exclude' ?& ARRAY[article->>'url',second->>'url',third->>'url'];
  ASSERT public.ratchet('radar-check',ns,item,job->>'token')->>'value'='allowed';
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision','enabled',false));
  ASSERT pg_temp.send_result(ns,job,bundle)='skipped';
  prior := pg_temp.job(ns,item);
  ASSERT prior @> '{"web":true,"scout":false}' AND prior->'token'<>job->'token';
  ASSERT public.ratchet('radar-check',ns,item,prior->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,prior,article)='skipped';
  ASSERT pg_temp.send_result(ns,prior,'{"title":"Car","url":"https://en.wikipedia.org/?curid=12",
    "site":"en.wikipedia.org","excerpt":"","reason":"Old approval","alternatives":[]}')='skipped';
  ASSERT pg_temp.send_result(ns,prior,'{}')='checked';
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision'));
  profile := pg_temp.scout(ns,ticket,web||jsonb_build_object('revision',profile->'revision','enabled',false));
  ASSERT profile @> '{"scout":true,"nextRun":0,"items":[{"web":false,"scout":false}]}';
  ASSERT pg_temp.job(ns,item) @> '{"web":false,"scout":false}';
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision','enabled',false));
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile @> '{"scout":true,"nextRun":0,"items":[{"web":false,"scout":false}]}';
  profile := pg_temp.scout(ns,ticket,web||jsonb_build_object('revision',profile->'revision'));
  ASSERT pg_temp.job(ns,item) @> '{"web":true,"scout":false}';
  profile := pg_temp.scout(ns,ticket,jsonb_build_object(
    'action','resumeScout','item',item,'revision',profile->'revision'));
  ASSERT profile @> '{"scout":true,"items":[{"web":true,"scout":true}]}';
  ASSERT pg_temp.job(ns,item) IS NULL; -- Stopping and restarting cannot clear a backoff.
  ASSERT pg_temp.scout(ns,ticket,jsonb_build_object(
    'action','resumeScout','item',item,'revision',profile->'revision')) ? 'error';

  -- New hints need confirmation even after account-wide consent.
  hint := add_req||jsonb_build_object('query','headphones','revision',profile->'revision',
    'topic','Headphones','source','What are good headphones?','fingerprint',repeat('1',64));
  ASSERT public.ratchet('radar-hint',ns,ticket,hint::text)->>'value'='noticed';
  profile := pg_temp.scout(ns,ticket);
  SELECT i->>'id' INTO hint_id FROM jsonb_array_elements(profile->'items') i WHERE i->>'query'='headphones';
  ASSERT pg_temp.job(ns,hint_id) IS NULL;
  ASSERT profile @> '{"items":[{"query":"headphones","scout":false,"status":"noticed","web":false,"nextRun":0}]}';
  hint := hint||jsonb_build_object('chat','other','source','Any more headphones?','revision',profile->'revision',
    'fingerprint',repeat('2',64));
  ASSERT public.ratchet('radar-hint',ns,ticket,hint::text)->>'value'='added';
  job := pg_temp.job(ns,hint_id);
  ASSERT job @> '{"query":"headphones","scout":true,"web":true}';
  ASSERT public.ratchet('radar-check',ns,hint_id,job->>'token')->>'value'='allowed';
  profile := pg_temp.scout(ns,ticket);
  profile := pg_temp.scout(ns,ticket,web||jsonb_build_object(
    'revision',profile->'revision','item',hint_id,'enabled',false));
  ASSERT pg_temp.send_result(ns,job,bundle)='skipped';
  ASSERT pg_temp.job(ns,hint_id) @> '{"web":false,"scout":false}';

  -- Follow-up constraints narrow a single open observation without ever
  -- forwarding the two source messages or reviving stale authorizations.
  add_req := add_req||jsonb_build_object('query','Honda Civic','topic','Civic','source','Considering a Honda Civic.',
    'revision',profile->'revision');
  ASSERT public.ratchet('radar-add',ns,ticket,add_req::text)->>'value'='added';
  profile := pg_temp.scout(ns,ticket);
  SELECT i->>'id' INTO fresh FROM jsonb_array_elements(profile->'items') i WHERE i->>'query'='honda civic';
  prior := pg_temp.job(ns,fresh);
  later := add_req||jsonb_build_object('query','Honda Civic under 25000','source','Under 25000.',
    'revision',profile->'revision','refine',fresh);
  FOR bad IN SELECT * FROM jsonb_array_elements('[{"chat":"missing"},{"refine":false},{"refine":null},
    {"query":"Honda Civics"},{"query":"Honda Civic"},{"query":"Other"},{"revision":"stale"}]')
  LOOP
    ASSERT public.ratchet('radar-add',ns,ticket,(later||bad)::text)->>'value'='skipped';
  END LOOP;
  ASSERT public.ratchet('radar-hint',ns,ticket,(later||jsonb_build_object(
    'fingerprint',repeat('3',64)))::text)->>'value'='skipped';
  ASSERT public.ratchet('radar-add',ns,ticket,(later||jsonb_build_object(
    'refine',item,'query','Toyota Camry in Moscow'))::text)->>'value'='skipped';
  ASSERT public.ratchet('radar-add',ns,ticket,later::text)->>'value'='added';
  profile := pg_temp.scout(ns,ticket);
  ASSERT jsonb_array_length(profile->'items')=3;
  ASSERT profile @> '{"items":[{"query":"honda civic under 25000","firstChat":"sample","chat":"sample",
    "source":"Under 25000.","firstSource":"Considering a Honda Civic."}]}';
  ASSERT public.ratchet('radar-check',ns,fresh,prior->>'token')->>'value'='skipped';
  job := pg_temp.job(ns,fresh);
  ASSERT job @> '{"query":"honda civic under 25000","web":true,"scout":true}';
  ASSERT NOT job ?| ARRAY['source','firstSource','firstChat','chat','tenant','username'];

  -- Failed workers get at most three leases per local day. Recovery rotates
  -- the old token and does not ask the browser to retry before its slot.
  FOR n IN 1..3 LOOP
    ASSERT public.ratchet('radar-check',ns,fresh,job->>'token')->>'value'='allowed';
    UPDATE ratchet_private.radar_items SET web_until=now()-interval '1 second' WHERE id=fresh::uuid;
    ASSERT pg_temp.send_result(ns,job,bundle)='skipped';
    ASSERT pg_temp.job(ns,fresh) IS NULL;
    UPDATE ratchet_private.radar_items SET scout_attempt_at=now()-interval '6 minutes' WHERE id=fresh::uuid;
    IF n>1 THEN
      ASSERT pg_temp.job(ns,fresh) IS NULL;
      UPDATE ratchet_private.radar_items SET scout_attempt_at=now()-interval '16 minutes' WHERE id=fresh::uuid;
    END IF;
    prior := job;
    job := pg_temp.job(ns,fresh);
    IF n<3 THEN ASSERT job->'token'<>prior->'token'; ELSE ASSERT job IS NULL; END IF;
    ASSERT public.ratchet('radar-check',ns,fresh,prior->>'token')->>'value'='skipped';
  END LOOP;
  UPDATE ratchet_private.radar_items SET scout_attempt_at=now()-interval '1 day' WHERE id=fresh::uuid;
  job := pg_temp.job(ns,fresh);
  ASSERT public.ratchet('radar-check',ns,fresh,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,'{}')='checked';
  ASSERT pg_temp.job(ns,fresh) IS NULL;
  UPDATE ratchet_private.radar_items SET scout_attempt_at=now()-interval '1 day',
    scout_checked_at=now()-interval '1 day' WHERE id=fresh::uuid;
  job := pg_temp.job(ns,fresh);
  ASSERT public.ratchet('radar-check',ns,fresh,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object('title','Civic 2018',
    'url','https://auto.drom.ru/moscow/honda/civic/12345679.html','alternatives',jsonb_build_array(
      second,third||'{"title":"Civic 2020","url":"https://cars.motors.ru/civic/2"}')))='found';
  profile := pg_temp.scout(ns,ticket);
  ASSERT profile @> '{"items":[{"bundle":true,"title":"Civic 2018","alternatives":[{"title":"Civic 2020"}]}]}';
  ASSERT NOT profile @> '{"items":[{"alternatives":[{"title":"Camry 2020"}]}]}';
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision','enabled',false));
  ASSERT profile @> '{"scout":false,"nextRun":0,"items":[{"bundle":true,"web":false,"scout":false}]}';
  profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','reset','revision',profile->'revision'));
  ASSERT profile @> '{"enabled":false,"scout":false,"hour":19,"zone":"","nextRun":0,"items":[]}';
  ASSERT jsonb_array_length(profile->'items')=0;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes v WHERE v.item=(web->>'item')::uuid);
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';
END $$;

-- Local calendar dates, including the two discontinuities in US Pacific
-- time. PostgreSQL maps the skipped hour forward and prefers standard
-- time for the ambiguous hour. Each date still has at most one result.
DO $$
DECLARE
  owner ratchet_private.accounts%ROWTYPE;
  watch ratchet_private.radar_items%ROWTYPE;
BEGIN
  owner.radar_enabled := true;
  owner.radar_scout := true;
  owner.radar_zone := 'America/Los_Angeles';
  owner.radar_hour := 2;
  watch.scout_excluded := false;
  watch.seen := true;
  ASSERT ratchet_private.scout_next(owner,watch,'2025-03-09 08:15+00')='2025-03-09 10:00+00'::timestamptz;
  watch.scout_checked_at := '2025-03-09 10:02+00';
  ASSERT ratchet_private.scout_next(owner,watch,'2025-03-09 16:00+00')='2025-03-10 09:00+00'::timestamptz;
  owner.radar_hour := 1;
  ASSERT ratchet_private.scout_next(owner,watch,'2025-11-02 07:15+00')='2025-11-02 09:00+00'::timestamptz;
  watch.scout_checked_at := '2025-11-02 08:02+00';
  ASSERT ratchet_private.scout_next(owner,watch,'2025-11-02 09:00+00')='2025-11-03 09:00+00'::timestamptz;
  owner.radar_zone := 'Asia/Kathmandu';
  owner.radar_hour := 19;
  ASSERT ratchet_private.scout_next(owner,watch,'2025-11-05 13:15+00')='2025-11-05 13:15+00'::timestamptz;
  watch.scout_attempt_at := '2025-11-05 18:14+00';
  watch.scout_attempts := 1;
  ASSERT ratchet_private.scout_next(owner,watch,'2025-11-05 18:14+00')='2025-11-06 13:15+00'::timestamptz;
  ASSERT ratchet_private.scout_next(owner,watch,'2025-11-06 08:14+00')='2025-11-06 13:15+00'::timestamptz;
END $$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  add_req jsonb := '{"expected":{"tenant":"default","username":"owner"},
    "topic":"Car","query":"Car","source":"Considering a new car.","chat":"sample"}';
  article jsonb := '{"title":"Car review","url":"https://cars.motors.ru/vehicles/1",
    "site":"cars.motors.ru","excerpt":"","reason":"Matches Car"}';
  profile jsonb; web jsonb; job jsonb; later jsonb; watch text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/sample','{}'||chr(10));
  ASSERT public.ratchet('radar-add',ns,ticket,(add_req||jsonb_build_object(
    'revision',pg_temp.scout(ns,ticket)->'revision'))::text)->>'value'='added';
  profile := pg_temp.scout(ns,ticket);
  watch := profile#>>'{items,0,id}';
  web := jsonb_build_object('action','web','enabled',true,'item',watch,'revision',profile->'revision');
  profile := pg_temp.scout(ns,ticket,web);
  profile := pg_temp.scout(ns,ticket,web||jsonb_build_object('revision',profile->'revision','enabled',false));
  later := add_req||jsonb_build_object('query','Car in Moscow','refine',watch,'revision',profile->'revision');
  ASSERT public.ratchet('radar-add',ns,ticket,later::text)->>'value'='skipped'; -- Once fixed, always fixed.
  profile := pg_temp.scout(ns,ticket,jsonb_build_object(
    'action','scout','enabled',true,'hour',0,'zone','UTC','revision',profile->'revision'));
  job := pg_temp.job(ns,watch);
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,article)='found'; -- One result needs no alternatives field.
  profile := pg_temp.scout(ns,ticket);
  ASSERT profile @> '{"items":[{"bundle":true,"title":"Car review"}]}';
  ASSERT profile#>'{items,0,alternatives}'='[]'::jsonb;
  profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','seen','item',watch,'revision',profile->'revision'));
  UPDATE ratchet_private.radar_items SET scout_attempt_at=now()-interval '1 day',
    scout_checked_at=now()-interval '1 day' WHERE id=watch::uuid;
  job := pg_temp.job(ns,watch);
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,article||'{"url":"https://cars.motors.ru/vehicles/2","alternatives":[]}')='found';
  ASSERT pg_temp.scout(ns,ticket) @> '{"items":[{"seen":false,"url":"https://cars.motors.ru/vehicles/2"}]}';
  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns;
  ASSERT (SELECT NOT radar_scout AND NOT radar_enabled AND radar_hour=19 AND radar_zone=''
      FROM ratchet_private.accounts WHERE installation=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
END $$;

CREATE FUNCTION pg_temp.retry(ns text,job jsonb,phrase text)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-retry',ns,job->>'id',
    jsonb_build_object('token',job->'token','query',phrase)::text)->>'value'
$$;

-- An immediate check still requires a fresh grant for the first browser
-- visit and exactly one more authorization for a derived search phrase.
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  add_req jsonb := '{"expected":{"tenant":"default","username":"owner"},
    "topic":"Software","query":"Rattle compiler updates","source":"Private note","chat":"sample"}';
  schedule jsonb := '{"action":"scout","enabled":true,"instant":true,"hour":0,"zone":"UTC"}';
  phrase text := 'rattle compiler';
  stamp bigint := floor(extract(epoch FROM now()-interval '1 hour')*1000)::bigint;
  article jsonb := '{"title":"Compiler update","url":"https://news.ycombinator.com/item?id=999",
    "site":"news.ycombinator.com","excerpt":"","reason":"New features","matchedQuery":"rattle compiler"}';
  car jsonb := '{"title":"Camry 2018","url":"https://auto.drom.ru/moscow/toyota/camry/12345678.html",
    "site":"auto.drom.ru","excerpt":"","reason":"New offer"}';
  read_box text := '{"action":"read","expected":{"tenant":"default","username":"owner"}}';
  profile jsonb; job jsonb; other jsonb; old jsonb; receipt jsonb; invalid jsonb; watch text; candidate text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/sample','{}'||chr(10));
  ASSERT public.ratchet('radar-add',ns,ticket,(add_req||jsonb_build_object(
    'revision',pg_temp.scout(ns,ticket)->'revision'))::text)->>'value'='added';
  profile := pg_temp.scout(ns,ticket);
  watch := profile#>>'{items,0,id}';
  ASSERT profile @> '{"instant":false}';
  schedule := schedule||jsonb_build_object('revision',profile->'revision');
  FOR invalid IN SELECT * FROM jsonb_array_elements('[{"instant":null},{"instant":"true"},{"enabled":false}]') LOOP
    ASSERT pg_temp.scout(ns,ticket,schedule||invalid) ? 'error';
  END LOOP;
  profile := pg_temp.scout(ns,ticket,schedule-'instant');
  ASSERT profile @> '{"scout":true,"instant":false}';
  old := pg_temp.job(ns,watch);
  ASSERT NOT old ?| ARRAY['instant','recentTitles'];
  ASSERT public.ratchet('radar-check',ns,watch,old->>'token')->>'value'='allowed';
  ASSERT pg_temp.retry(ns,old,phrase)='skipped';
  ASSERT pg_temp.send_result(ns,old,article||jsonb_build_object('publishedAt',stamp))='skipped';
  ASSERT pg_temp.send_result(ns,old,'{}')='checked';
  UPDATE ratchet_private.radar_items SET created_at=now()-interval '1 week' WHERE id=watch::uuid;
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile @> '{"scout":true,"instant":true}';
  ASSERT (profile->>'nextRun')::bigint>=floor(extract(epoch FROM statement_timestamp())*1000);
  job := pg_temp.job(ns,watch);
  ASSERT job @> '{"instant":true,"scout":true,"web":true,"query":"rattle compiler updates"}';
  ASSERT NOT job ?| ARRAY['source','chat','tenant','username'];
  ASSERT job->'recentTitles'='[]'::jsonb;
  ASSERT pg_temp.retry(ns,job,phrase)='skipped';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';
  ASSERT pg_temp.retry(ns||'_other',job,phrase)='skipped';
  ASSERT pg_temp.retry(ns,old,phrase)='skipped';
  ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object('publishedAt',stamp))='skipped';
  FOREACH candidate IN ARRAY ARRAY['rattle','rattle compiler updates','compiler rattle','compiler compiler',
      'rattle  compiler','rattle compiler news','private note','rattle compiler?'] LOOP
    ASSERT pg_temp.retry(ns,job,candidate)='skipped',candidate;
  END LOOP;
  UPDATE ratchet_private.accounts SET radar_muted=ARRAY[public.digest(phrase,'sha256')] WHERE installation=ns;
  ASSERT pg_temp.retry(ns,job,phrase)='skipped';
  UPDATE ratchet_private.accounts SET radar_muted='{}' WHERE installation=ns;
  ASSERT pg_temp.retry(ns,job,phrase)='allowed';
  ASSERT pg_temp.retry(ns,job,phrase)='skipped';
  ASSERT pg_temp.retry(ns,job,'compiler updates')='skipped';
  ASSERT pg_temp.send_result(ns,job,'{}')='skipped';
  ASSERT pg_temp.send_result(ns,job,'{"matchedQuery":"compiler updates"}')='skipped';
  ASSERT pg_temp.send_result(ns,job,article)='skipped';
  FOR invalid IN SELECT * FROM jsonb_array_elements(jsonb_build_array(null,'123',0,-1,stamp+86400000,
      stamp-604800000,stamp+0.1,999999999999999999999)) LOOP
    ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object('publishedAt',invalid))='skipped';
  END LOOP;
  article := article||jsonb_build_object('publishedAt',stamp);
  other := (article-ARRAY['reason','matchedQuery'])||
    '{"title":"Compiler roadmap","url":"https://news.ycombinator.com/item?id=998"}';
  ASSERT pg_temp.send_result(ns,job,article||jsonb_build_object('alternatives',
    jsonb_build_array(other-'publishedAt')))='skipped';
  article := article||jsonb_build_object('alternatives',jsonb_build_array(other));
  ASSERT pg_temp.send_result(ns,job,article)='found';
  ASSERT pg_temp.retry(ns,job,phrase)='skipped';
  profile := pg_temp.scout(ns,ticket);
  receipt := article||'{"query":"rattle compiler updates"}';
  ASSERT profile->'items'->0 @> receipt AND profile @> '{"nextRun":0}';
  UPDATE ratchet_private.radar_items SET instant_attempt_at=now()-interval '31 minutes' WHERE id=watch::uuid;
  ASSERT pg_temp.job(ns,watch) IS NULL; -- Unread.
  profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','seen','item',watch,'revision',profile->'revision'));
  job := pg_temp.job(ns,watch);
  ASSERT job->'exclude' ?& ARRAY[article->>'url',other->>'url'];
  ASSERT job->'recentTitles'=jsonb_build_array(article->'title',other->'title');
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.retry(ns,job,phrase)='allowed';
  ASSERT pg_temp.send_result(ns,job,'{"matchedQuery":"rattle compiler"}')='checked';
  ASSERT pg_temp.job(ns,watch) IS NULL;
  profile := pg_temp.scout(ns,ticket);
  ASSERT (profile->>'nextRun')::bigint>=extract(epoch FROM now()+interval '29 minutes')*1000;
  ASSERT profile->'items'->0 @> receipt; -- A miss preserves the previous delivery.
  profile := pg_temp.scout(ns,ticket,(schedule-'instant')||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile @> '{"scout":true,"instant":false}' AND profile->'items'->0 @> receipt;
  ASSERT pg_temp.job(ns,watch) IS NULL; -- The earlier daily check still counts.
  ASSERT (public.ratchet('inbox',ns,ticket,read_box)->>'value')::jsonb->'messages'->0 @> receipt;
  profile := pg_temp.scout(ns,ticket,schedule||jsonb_build_object('revision',profile->'revision'));
  ASSERT pg_temp.job(ns,watch) IS NULL;

  -- Neither a stale worker nor stopping and resuming can reset the backoff.
  UPDATE ratchet_private.radar_items SET instant_attempt_at=now()-interval '31 minutes' WHERE id=watch::uuid;
  FOR n IN 1..3 LOOP
    job := pg_temp.job(ns,watch);
    ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
    IF n=1 THEN
      ASSERT pg_temp.retry(ns,job,phrase)='allowed';
      profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','web','enabled',false,
        'item',watch,'revision',profile->'revision'));
      ASSERT profile @> '{"items":[{"web":false,"scout":false}]}';
      profile := pg_temp.scout(ns,ticket,jsonb_build_object('action','resumeScout','item',watch,'revision',profile->'revision'));
    ELSE
      UPDATE ratchet_private.radar_items SET web_until=now()-interval '1 second' WHERE id=watch::uuid;
    END IF;
    ASSERT pg_temp.retry(ns,job,phrase)='skipped';
    ASSERT pg_temp.send_result(ns,job,article)='skipped';
    ASSERT pg_temp.job(ns,watch) IS NULL;
    UPDATE ratchet_private.radar_items SET instant_attempt_at=now()-
      CASE n WHEN 1 THEN interval '4 minutes' WHEN 2 THEN interval '14 minutes' ELSE interval '29 minutes' END
      WHERE id=watch::uuid;
    ASSERT pg_temp.job(ns,watch) IS NULL;
    UPDATE ratchet_private.radar_items SET instant_attempt_at=instant_attempt_at-interval '2 minutes' WHERE id=watch::uuid;
  END LOOP;
  job := pg_temp.job(ns,watch);
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,(article-ARRAY['matchedQuery','alternatives'])||
    '{"url":"https://news.ycombinator.com/item?id=997","title":"  COMPILER ROADMAP "}')='checked';
  ASSERT jsonb_array_length((public.ratchet('inbox',ns,ticket,read_box)->>'value')::jsonb->'messages')=1;

  -- Short phrases may use a fixed news suffix, never extra search terms
  -- from another chat, a dropped number, or alternative punctuation.
  ASSERT ratchet_private.scout_variant('rattle','rattle news');
  ASSERT ratchet_private.scout_variant('новый компилятор','новый компилятор новости');
  ASSERT ratchet_private.scout_variant('новый компилятор кода','компилятор кода');
  ASSERT NOT ratchet_private.scout_variant('rattle','rattle price');
  ASSERT NOT ratchet_private.scout_variant('rattle 2 compiler','rattle compiler');
  ASSERT NOT ratchet_private.scout_variant('rattle!','rattle! news');
  ASSERT NOT ratchet_private.scout_variant(repeat('a',100),repeat('a',100)||' news');
  ASSERT public.ratchet('radar-add',ns,ticket,(add_req||jsonb_build_object(
    'query','Toyota Camry','revision',profile->'revision'))::text)->>'value'='added';
  watch := pg_temp.scout(ns,ticket)#>>'{items,0,id}';
  job := pg_temp.job(ns,watch);
  ASSERT job->>'query'='toyota camry';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT pg_temp.send_result(ns,job,car)='found';
  ASSERT NOT (pg_temp.scout(ns,ticket)->'items'->0) ?| ARRAY['matchedQuery','publishedAt'];
  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns;
  ASSERT NOT (SELECT radar_instant FROM ratchet_private.accounts WHERE installation=ns);
END $$;
ROLLBACK;
