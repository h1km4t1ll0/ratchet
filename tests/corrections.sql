-- Disposable PostgreSQL only. No planner, browser or external services are used.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

-- Pin both the decision and the extracted topic. Prices are evidence only.
DO $$
DECLARE
  sample record;
  words text;
BEGIN
  FOR sample IN SELECT * FROM (VALUES
    ('I’ve already bought a Toyota Camry!', 'purchased', 'toyota camry'),
    ('Я уже купила Камри.', 'purchased', 'камри'),
    ('My budget for the Camry is now $21000.', 'budget', 'camry'),
    ('I changed my budget for a Camry to $21000.', 'budget', 'camry'),
    ('My budget for night photography changed to 900 USD.', 'budget', 'night photography'),
    ('Мой бюджет на Камри теперь 2 300 000 рублей.', 'budget', 'камри'),
    ('Я поменяла бюджет на Камри до 2 млн рублей.', 'budget', 'камри'),
    ('My goal for night photography has changed.', 'changed', 'night photography'),
    ('Я поменяла цель по Камри.', 'changed', 'камри'),
    ('Please pause tracking the Camry for now.', 'postponed', 'camry'),
    ('Я перенёс покупку Тойоты Камри.', 'postponed', 'тойоты камри'),
    ('I lost interest in the Camry.', 'cancelled', 'camry'),
    ('Меня больше не интересует Камри.', 'cancelled', 'камри')
  ) AS cases(phrase,reason,subject) LOOP
    ASSERT ratchet_private.interest_intent(sample.phrase)
      =jsonb_build_object('reason',sample.reason,'subject',sample.subject), sample.phrase;
    ASSERT ratchet_private.interest_objection(sample.phrase), sample.phrase;
  END LOOP;
  FOREACH words IN ARRAY ARRAY[
    '"I bought a Camry."', 'Я сказал «Я купил Камри».', 'I bought "Camry".', 'She bought a Camry.',
    'I have not bought a Camry.', 'Я не купил Камри.', 'Я купил не Камри.', 'I bought a Camry?',
    'If I bought a Camry.', 'I bought a Camry or Corolla.', 'Я купила Камри и Короллу.',
    'Я купил машину.', 'I bought it.', 'I bought a Camry. Keep searching.', E'I bought a Camry\n',
    'My goal for Camry has not changed.', 'Мой бюджет на Камри не изменился.',
    'My budget for Camry is now $0.', 'My budget for Camry is now $2 and $3.',
    'My budget for Camry is now $1000000000.', 'Бюджет на Камри теперь 12 00 рублей.'
  ] LOOP
    ASSERT ratchet_private.interest_intent(words) IS NULL, words;
  END LOOP;

  ASSERT ratchet_private.interest_matches('Камри','Toyota Camry до 2 млн в Москве');
  ASSERT ratchet_private.interest_matches('Toyota Camry','Камри в Казани до 2 млн от 2020 пробег до 80000 км');
  ASSERT ratchet_private.interest_matches('night camera','night camera under $950');
  ASSERT ratchet_private.interest_matches('local LLMs','local llm');
  ASSERT ratchet_private.interest_matches('camry','toyota camry до 2 млн и от 2020');
  ASSERT ratchet_private.interest_matches('camry','toyota camry от 2020 до 2 лямов');
  ASSERT NOT ratchet_private.interest_matches('camry','camry and under 20000');
  ASSERT NOT ratchet_private.interest_matches('camry','camry under 20000 under 25000');
  ASSERT NOT ratchet_private.interest_matches('football','football under 12');
  ASSERT NOT ratchet_private.interest_matches('weather','weather up to 2020');
  ASSERT NOT ratchet_private.interest_objection('The stop button is blue');
  ASSERT ratchet_private.interest_matches('Рав-4','toyota rav4 in moscow');
  FOREACH words IN ARRAY ARRAY[
    'scamry','camryx','Camry seats','Toyota Camry vs Corolla','Honda Camry',
    'Камри в Москве запчасти','Камри до завтра','Камри до 2 млн и выше','Toyota Camry under $0',
    'Toyota Camry under $9000 roof rack','Camry in Moscow except downtown','not a Camry'
  ] LOOP
    ASSERT NOT ratchet_private.interest_matches('camry',words), words;
  END LOOP;
  ASSERT NOT ratchet_private.interest_matches('camera','night camera under $950');
  ASSERT NOT ratchet_private.interest_matches('camry seats','Toyota Camry');
END $$;

CREATE FUNCTION pg_temp.api(ns text,ticket text,op text DEFAULT 'auth',payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet(op,ns,ticket,(
    '{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||
    CASE WHEN op='auth' THEN '{"op":"radar"}'::jsonb ELSE '{}'::jsonb END||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.settings(ns text,ticket text,memory boolean)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  ASSERT pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','settings','semantic',true,
    'memory',memory,'mail',false,'zone','UTC','revision',pg_temp.api(ns,ticket,'agenda')->'revision'))
    @> jsonb_build_object('semantic',true,'memory',memory);
END $$;
CREATE FUNCTION pg_temp.worker(ns text,k text,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('agenda-worker',ns,k,payload::text)->>'value'
$$;
CREATE FUNCTION pg_temp.observe(ns text,ticket text,channel text,words text)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.worker(ns,'observe',jsonb_build_object('ticket',ticket,'chat',channel,'text',words,
    'expected','{"tenant":"default","username":"owner"}'::jsonb,
    'revision',pg_temp.api(ns,ticket,'agenda')->'revision'))
$$;
CREATE FUNCTION pg_temp.message(ns text,ticket text,channel text,words text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.ratchet('append',ns,'sessions/'||channel,jsonb_build_object('role','user','content',words)::text);
  ASSERT pg_temp.observe(ns,ticket,channel,words)='added', words;
END $$;
CREATE FUNCTION pg_temp.due(ns text,watch text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT row FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) row
    WHERE row->>'id'=watch
$$;

-- A signed-in owner can suspend exactly one of their watches after opting in.
DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  words text := 'I bought a Camry.';
  profile jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true),(ns,'default','other','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM pg_temp.settings(ns,ticket,false);
  PERFORM pg_temp.message(ns,ticket,'shop','Compare Toyota Camry prices');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Camry','toyota camry','Compare Toyota Camry prices','shop'),
      (ns,'default','other','Camry','toyota camry','Private quote','shop');
  PERFORM pg_temp.message(ns,ticket,'disabled',words);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND intent_paused);
  PERFORM pg_temp.settings(ns,ticket,true);
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Camry in Kazan','камри в казани','Kazan','shop');
  PERFORM pg_temp.message(ns,ticket,'ambiguous',words);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND intent_paused);
  DELETE FROM ratchet_private.radar_items WHERE installation=ns AND query='камри в казани';
  PERFORM pg_temp.message(ns,ticket,'negated','I have not bought a Camry.');
  PERFORM pg_temp.message(ns,ticket,'accessory','I bought Camry seats.');
  PERFORM public.ratchet('append',ns,'sessions/other',jsonb_build_object('role','assistant','content',words)::text);
  ASSERT pg_temp.observe(ns,ticket,'other',words)='skipped';
  ASSERT pg_temp.observe(ns,ticket,'negated',words)='skipped';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND intent_paused);
  PERFORM pg_temp.message(ns,ticket,'confirmed',words);
  profile := pg_temp.api(ns,ticket);
  ASSERT jsonb_array_length(profile->'items')=1 AND profile::text NOT LIKE '%Private quote%';
  ASSERT profile @> '{"items":[{"intentPaused":true,"intentChat":"confirmed","web":false}]}';
  ASSERT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND username='other'
    AND NOT intent_paused AND intent_ref IS NULL);
  -- The planner can evict a cited event long before a review takes place.
  DELETE FROM ratchet_private.agenda_context WHERE seq=(SELECT intent_ref
    FROM ratchet_private.radar_items WHERE installation=ns AND username='owner');
  ASSERT pg_temp.observe(ns,ticket,'confirmed',words)='skipped';
  -- A rewrite must not substitute a different valid reason under the old review.
  UPDATE ratchet_private.events SET value='{"role":"user","content":"I changed my goal for Camry."}'
    WHERE space=ns AND key='sessions/confirmed';
  ASSERT pg_temp.api(ns,ticket)->'revision'<>profile->'revision';
  profile := pg_temp.api(ns,ticket)#>'{items,0}';
  ASSERT profile->'intentPaused'='true' AND NOT profile ?| ARRAY['intentAt','intentChat','intentReason','intentSource'];
  PERFORM pg_temp.message(ns,ticket,'later','I changed my budget for Camry.');
  ASSERT pg_temp.api(ns,ticket)#>>'{items,0,intentReason}'='budget';
  PERFORM pg_temp.settings(ns,ticket,false);
  PERFORM pg_temp.settings(ns,ticket,true);
  profile := pg_temp.api(ns,ticket)#>'{items,0}';
  ASSERT profile->'intentPaused'='true' AND NOT profile ?| ARRAY['intentAt','intentChat','intentReason','intentSource'];
END $$;

-- Original request, later purchase, revised budget and a new goal in separate chats.
DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  watch text;
  source text := 'Find a Toyota Camry for my commute';
  purchased text := 'I already bought a Camry!';
  budget text := 'Мой бюджет на Камри теперь 2 300 000 рублей.';
  change text := 'My goal for the Camry has changed.';
  scout jsonb := '{"action":"scout","enabled":true,"instant":true,"zone":"UTC","hour":0}';
  profile jsonb; prior jsonb; job jsonb; plan jsonb; resume jsonb; retry jsonb;
  stamp bigint;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM pg_temp.settings(ns,ticket,true);
  PERFORM pg_temp.message(ns,ticket,'shop',source);
  PERFORM pg_temp.message(ns,ticket,'shop','Pack a torch');
  ASSERT public.ratchet('radar-add',ns,ticket,jsonb_build_object('expected',
    '{"tenant":"default","username":"owner"}'::jsonb,'revision',pg_temp.api(ns,ticket)->'revision',
    'topic','Camry','query','Toyota Camry','chat','shop','source',source)::text)->>'value'='added';
  profile := pg_temp.api(ns,ticket);
  watch := profile#>>'{items,0,id}';
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','web','enabled',true,
    'item',watch,'revision',profile->'revision'));
  ASSERT profile @> '{"items":[{"web":true,"scout":false}]}';
  profile := pg_temp.api(ns,ticket,'auth',scout||jsonb_build_object('revision',profile->'revision'));
  job := pg_temp.due(ns,watch);
  ASSERT job @> '{"query":"toyota camry","web":true,"scout":true,"instant":true}';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  retry := jsonb_build_object('token',job->'token','query','toyota camry news');
  ASSERT public.ratchet('radar-retry',ns,watch,retry::text)->>'value'='allowed';
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  plan := pg_temp.worker(ns,'claim','{"key":"sample"}')::jsonb;
  ASSERT plan->'sources' @> jsonb_build_array(jsonb_build_object('chat','shop','text',source));
  plan := jsonb_build_object('token',plan->'token','kind','think');
  ASSERT pg_temp.worker(ns,'check',plan)='allowed';

  PERFORM public.ratchet('append',ns,'sessions/late','{"role":"user","content":"Stop tracking Camry."}');
  PERFORM pg_temp.message(ns,ticket,'bought',purchased);
  ASSERT pg_temp.worker(ns,'finish',plan||'{"tasks":[]}')='skipped';
  ASSERT pg_temp.due(ns,watch) IS NULL;
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';
  ASSERT public.ratchet('radar-retry',ns,watch,retry::text)->>'value'='skipped';
  ASSERT public.ratchet('radar-finish',ns,watch,jsonb_build_object('token',job->'token',
    'matchedQuery',retry->'query')::text)->>'value'='skipped';
  ASSERT EXISTS(SELECT FROM ratchet_private.radar_items WHERE id=watch::uuid AND web_until IS NULL
    AND retry_query IS NULL AND token::text<>job->>'token');
  prior := pg_temp.api(ns,ticket);
  ASSERT prior->'revision'<>profile->'revision';
  ASSERT prior @> '{"items":[{"intentPaused":true,"intentReason":"purchased","intentChat":"bought",
    "intentSource":"I already bought a Camry!","web":true,"scout":false,"nextRun":0}]}';
  PERFORM pg_temp.observe(ns,ticket,'late','Stop tracking Camry.');
  ASSERT pg_temp.api(ns,ticket)=prior;
  resume := jsonb_build_object('action','resumeInterest','item',watch,'revision',prior->'revision');

  PERFORM pg_temp.message(ns,ticket,'budget',budget);
  profile := pg_temp.api(ns,ticket,'auth','{"action":"brain"}');
  SELECT ratchet_private.agenda_ms(created_at) INTO STRICT stamp FROM ratchet_private.events
    WHERE space=ns AND key='sessions/budget';
  ASSERT profile->'revision'<>prior->'revision';
  ASSERT profile#>'{items,0}' @> jsonb_build_object('intentPaused',true,'intentReason','budget',
    'intentChat','budget','intentSource',budget,'intentAt',stamp,'query','toyota camry','source',source);
  ASSERT pg_temp.api(ns,ticket,'auth',resume) ? 'error';
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"action":"resumeLocal"}') ? 'error';
  PERFORM public.ratchet('append',ns,'sessions/backlog','{"role":"user","content":"I bought a Camry."}');
  PERFORM pg_temp.message(ns,ticket,'goal',change);
  prior := pg_temp.api(ns,ticket);
  ASSERT prior->'revision'<>profile->'revision' AND prior::text NOT LIKE '%2 300 000%';
  ASSERT prior#>'{items,0}' @> jsonb_build_object('intentPaused',true,'intentReason','changed',
    'intentChat','goal','intentSource',change,'web',true,'scout',false,'nextRun',0);
  ASSERT pg_temp.due(ns,watch) IS NULL;
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  plan := pg_temp.worker(ns,'claim','{"key":"sample"}')::jsonb;
  ASSERT plan->'memory'='[]'::jsonb AND plan->'sources'='[{"chat":"shop","text":"Pack a torch"}]'::jsonb;
  ASSERT public.ratchet('radar-add',ns,ticket,jsonb_build_object('expected',
    '{"tenant":"default","username":"owner"}'::jsonb,'revision',prior->'revision',
    'topic','Camry in Moscow','query','Камри в Москве','chat','shop','source',source)::text)->>'value'='skipped';

  -- Erasing the most recent correction must not expose older evidence or silently resume.
  resume := resume||jsonb_build_object('revision',prior->'revision');
  PERFORM public.ratchet('delete-chat',ns,'goal','');
  profile := pg_temp.api(ns,ticket);
  ASSERT profile->'revision'<>prior->'revision' AND profile#>'{items,0,intentPaused}'='true';
  ASSERT NOT (profile#>'{items,0}') ?| ARRAY['intentAt','intentChat','intentReason','intentSource'];
  ASSERT pg_temp.due(ns,watch) IS NULL;
  ASSERT pg_temp.api(ns,ticket,'auth',resume) ? 'error';
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"action":"resumeLocal"}') ? 'error';

  PERFORM pg_temp.observe(ns,ticket,'backlog','I bought a Camry.');
  ASSERT pg_temp.api(ns,ticket)=profile;

  -- A fresh local decision revokes both the one-query and account-wide grants for this item.
  resume := resume||jsonb_build_object('action','resumeLocal','revision',profile->'revision');
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"web":true}') ? 'error';
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"query":"broader search"}') ? 'error';
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"expected":{"tenant":"default","username":"other"}}') ? 'error';
  profile := pg_temp.api(ns,ticket,'auth',resume);
  ASSERT profile->'scout'='true' AND profile#>'{items,0}' @> jsonb_build_object('intentPaused',false,
    'web',false,'scout',false,'nextRun',0,'query','toyota camry','source',source,'chat','shop');
  ASSERT EXISTS(SELECT FROM ratchet_private.radar_items WHERE id=watch::uuid AND scout_excluded AND NOT web);
  ASSERT pg_temp.api(ns,ticket,'auth',resume) ? 'error';
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','scout','enabled',false,
    'hour',0,'zone','UTC','revision',profile->'revision'));
  ASSERT profile->'scout'='false';
  profile := pg_temp.api(ns,ticket,'auth',scout||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile->'scout'='true';
  job := pg_temp.due(ns,watch);
  ASSERT job @> '{"web":false,"scout":false,"query":"toyota camry"}' AND job::text NOT LIKE '%2 300 000%';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';
  ASSERT public.ratchet('radar-retry',ns,watch,(retry||jsonb_build_object('token',job->'token'))::text)->>'value'='skipped';

  -- Only an explicit per-item regrant can restore Scout. Legacy resume keeps that grant.
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','resumeScout','item',watch,
    'revision',profile->'revision'));
  ASSERT profile @> '{"items":[{"web":true,"scout":true}]}';
  PERFORM pg_temp.message(ns,ticket,'later','Пока отложил покупку Камри.');
  profile := pg_temp.api(ns,ticket);
  ASSERT profile @> '{"items":[{"intentPaused":true,"intentReason":"postponed"}]}';
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','resumeInterest','item',watch,
    'revision',profile->'revision'));
  ASSERT profile @> '{"items":[{"intentPaused":false,"web":true,"scout":true,"query":"toyota camry"}]}';
  ASSERT NOT (profile#>'{items,0}') ?| ARRAY['intentAt','intentChat','intentReason','intentSource'];
END $$;
ROLLBACK;
