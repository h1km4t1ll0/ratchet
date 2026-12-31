-- Private title rules. Synthetic planner and browser receipts only.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.api(ns text,ticket text,payload jsonb DEFAULT '{}',op text DEFAULT 'auth')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet(op,ns,ticket,(
    '{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||
    CASE WHEN op='auth' THEN '{"op":"radar"}'::jsonb ELSE '{}'::jsonb END||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.job(ns text,watch text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT j FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) j
    WHERE j->>'id'=watch
$$;
CREATE FUNCTION pg_temp.finish(ns text,job jsonb,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-finish',ns,job->>'id',
    (jsonb_build_object('token',job->'token')||payload)::text)->>'value'
$$;

DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  settings jsonb := '{"action":"settings","semantic":true,"memory":true,"mail":false,"zone":"UTC"}';
  boost jsonb := '{"mode":"boost","term":"macro"}';
  hide_rule jsonb := '{"mode":"hide","term":"sponsored"}';
  result jsonb := '{"title":"Field guide","site":"photography.org","url":"https://photography.org/guide",
    "excerpt":"New equipment","reason":"Wildlife cameras","route":"web","candidates":3,"hidden":2}';
  watch text; weak text; peer text; paused text; sibling text;
  profile jsonb; edit jsonb; bad jsonb; job jsonb; turn jsonb; retry jsonb;
  prior jsonb; snapshot jsonb; delivery jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true),(ns,'default','other','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.interest_preference(jsonb)','EXECUTE');
  profile := pg_temp.api(ns,ticket,settings||jsonb_build_object(
    'revision',pg_temp.api(ns,ticket,'{}','agenda')->'revision'),'agenda');
  ASSERT profile->'memory'='true';
  FOR turn IN SELECT * FROM jsonb_array_elements('[
    {"chat":"travel","text":"Wildlife in winter"},{"chat":"gear","text":"Compare lightweight cameras"}]')
  LOOP
    PERFORM public.ratchet('append',ns,'sessions/'||(turn->>'chat'),
      jsonb_build_object('role','user','content',turn->'text')::text);
    ASSERT public.ratchet('agenda-worker',ns,'observe',(turn||jsonb_build_object('ticket',ticket,
      'expected','{"tenant":"default","username":"owner"}'::jsonb,'revision',profile->'revision'))::text)->>'value'='added';
  END LOOP;
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  job := (public.ratchet('agenda-worker',ns,'claim','{"key":"sample"}')->>'value')::jsonb;
  job := jsonb_build_object('kind','think','token',job->'token');
  ASSERT public.ratchet('agenda-worker',ns,'check',job::text)->>'value'='allowed';
  ASSERT public.ratchet('agenda-worker',ns,'finish',(job||
    '{"tasks":[],"watch":{"query":"wildlife cameras","refs":[0,1]}}')::text)->>'value'='saved';
  watch := pg_temp.api(ns,ticket)#>>'{items,0,id}';
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source,fingerprint)
    VALUES(ns,'default','owner','Hint','lens','gear','Maybe',public.digest('hint','sha256')) RETURNING id INTO weak;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source)
    VALUES(ns,'default','other','Peer','wildlife cameras','gear','Peer') RETURNING id INTO peer;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source)
    VALUES(ns,'default','owner','Tripod','tripod','gear','My tripod') RETURNING id INTO sibling;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source,intent_paused,scout_excluded)
    VALUES(ns,'default','owner','Bag','bag','gear','My bag',true,true) RETURNING id INTO paused;

  profile := pg_temp.api(ns,ticket);
  edit := jsonb_build_object('action','preference','item',watch,'preference',boost,'revision',profile->'revision');
  ASSERT pg_temp.api(ns,ticket,edit||'{"expected":{"tenant":"default","username":"other"}}') @> '{"error":"AUTH"}';
  ASSERT pg_temp.api(ns,ticket,edit||jsonb_build_object('item',peer)) ? 'error';
  ASSERT pg_temp.api(ns,ticket,edit||jsonb_build_object('item',weak)) ? 'error';
  ASSERT pg_temp.api(ns,ticket,edit||jsonb_build_object('item',gen_random_uuid())) ? 'error';
  ASSERT pg_temp.api(ns,ticket,edit-'item') ? 'error';
  ASSERT pg_temp.api(ns,ticket,edit-'preference') ? 'error';
  ASSERT pg_temp.api(ns,ticket,edit-'revision') ? 'error';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"query":"new search"},{"web":true},{"enabled":true},{"item":"bad"},{"item":null},
    {"preference":true},{"preference":[]},{"preference":{}},{"preference":{"mode":"hide"}},
    {"preference":{"mode":"allow","term":"macro"}},{"preference":{"mode":"boost","term":"macro","web":true}},
    {"preference":{"mode":"hide","term":3}},{"preference":{"mode":"lower","term":"a"}},
    {"preference":{"mode":"boost","term":"123456789012345678901234567890123"}},
    {"preference":{"mode":"hide","term":"two words"}},{"preference":{"mode":"hide","term":"a.*"}}]')
  LOOP
    ASSERT pg_temp.api(ns,ticket,edit||bad) ? 'error',bad::text;
  END LOOP;
  ASSERT pg_temp.api(ns,ticket)=profile;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND preference IS NOT NULL);

  -- A local rule does not grant web access or reach a sibling watch or planner.
  SELECT ratchet_private.interests_snapshot(a) INTO STRICT snapshot
    FROM ratchet_private.agenda_state a WHERE installation=ns;
  ASSERT snapshot->'topics' @> '[{"topic":"wildlife cameras"}]';
  prior := pg_temp.job(ns,watch);
  profile := pg_temp.api(ns,ticket,edit);
  ASSERT profile->'revision'<>edit->'revision' AND pg_temp.api(ns,ticket,edit) ? 'error';
  ASSERT profile @> '{"scout":false,"items":[{"query":"wildlife cameras","web":false,"learned":true,
    "firstChat":"travel","chat":"gear","preference":{"mode":"boost","term":"macro"}}]}';
  ASSERT (SELECT count(*) FROM jsonb_array_elements(profile->'items') i WHERE i ? 'preference')=1;
  job := pg_temp.job(ns,watch);
  ASSERT job->'token'<>prior->'token' AND job->'preference'=boost AND job @> '{"web":false,"scout":false}';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';
  ASSERT pg_temp.finish(ns,prior,'{}')='skipped';
  ASSERT pg_temp.finish(ns,job,'{"preferenceApplied":true,"route":"feed","candidates":1,"hidden":1}')='skipped';
  ASSERT pg_temp.finish(ns,pg_temp.job(ns,sibling),'{"preferenceApplied":true}')='skipped';
  ASSERT NOT pg_temp.job(ns,sibling) ? 'preference' AND NOT pg_temp.job(ns,peer) ? 'preference';
  ASSERT (SELECT ratchet_private.interests_snapshot(a) FROM ratchet_private.agenda_state a WHERE installation=ns)=snapshot;

  -- Retiring a single-phrase request must not immediately queue a second
  -- visit. This watch has no Scout attempt counter to provide a delay.
  profile := pg_temp.api(ns,ticket,jsonb_build_object('action','web','enabled',true,
    'item',sibling,'revision',profile->'revision'));
  job := pg_temp.job(ns,sibling);
  ASSERT public.ratchet('radar-check',ns,sibling,job->>'token')->>'value'='allowed';
  SELECT to_jsonb(i) INTO STRICT prior FROM ratchet_private.radar_items i WHERE id=sibling::uuid;
  profile := pg_temp.api(ns,ticket,edit||jsonb_build_object('item',sibling,'revision',profile->'revision'));
  ASSERT profile @> '{"items":[{"query":"tripod","web":true,"preference":{"mode":"boost","term":"macro"}}]}';
  ASSERT (SELECT token::text<>job->>'token' AND to_jsonb(web_until)=prior->'web_until'
    FROM ratchet_private.radar_items WHERE id=sibling::uuid);
  ASSERT pg_temp.finish(ns,job,'{}')='skipped' AND pg_temp.job(ns,sibling) IS NULL;
  profile := pg_temp.api(ns,ticket,edit||jsonb_build_object('item',sibling,'preference',NULL,'revision',profile->'revision'));
  ASSERT pg_temp.job(ns,sibling) IS NULL;
  UPDATE ratchet_private.radar_items SET web_until=now()-interval '1 second' WHERE id=sibling::uuid;
  ASSERT pg_temp.job(ns,sibling) @> '{"query":"tripod","web":true}';

  -- Only an explicit Scout grant enables a lease. An edit retires the retry
  -- with it while preserving both the approved phrase and the spent attempt.
  profile := pg_temp.api(ns,ticket,jsonb_build_object('action','scout','enabled',true,'instant',true,
    'zone','UTC','hour',9,'revision',profile->'revision'));
  job := pg_temp.job(ns,watch);
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  retry := jsonb_build_object('token',job->'token','query','wildlife cameras news');
  ASSERT public.ratchet('radar-retry',ns,watch,retry::text)->>'value'='allowed';
  SELECT to_jsonb(i) INTO STRICT prior FROM ratchet_private.radar_items i WHERE id=watch::uuid;
  ASSERT prior->>'retry_query'=retry->>'query' AND prior->'instant_attempts'='1';
  edit := edit||jsonb_build_object('preference',hide_rule,'revision',profile->'revision');
  profile := pg_temp.api(ns,ticket,edit);
  ASSERT profile @> '{"scout":true,"instant":true,"hour":9,"zone":"UTC"}';
  ASSERT (SELECT token::text<>job->>'token' AND web_until IS NULL AND retry_query IS NULL
      AND to_jsonb(i)-ARRAY['token','web_until','retry_query','preference']=
          prior-ARRAY['token','web_until','retry_query','preference']
    FROM ratchet_private.radar_items i WHERE id=watch::uuid);
  ASSERT pg_temp.job(ns,watch) IS NULL;
  ASSERT pg_temp.finish(ns,job,'{"preferenceApplied":true,"matchedQuery":"wildlife cameras news"}')='skipped';
  ASSERT public.ratchet('radar-retry',ns,watch,retry::text)->>'value'='skipped';
  UPDATE ratchet_private.radar_items SET instant_attempt_at=now()-interval '31 minutes' WHERE id=watch::uuid;
  job := pg_temp.job(ns,watch);
  ASSERT job->'preference'=hide_rule AND job @> '{"query":"wildlife cameras","instant":true,"web":true}';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  retry := retry||jsonb_build_object('token',job->'token');
  ASSERT public.ratchet('radar-retry',ns,watch,retry::text)->>'value'='skipped';

  -- Reject legacy receipts and malformed counts without consuming the lease.
  result := result||jsonb_build_object('publishedAt',ratchet_private.agenda_ms(now()));
  ASSERT pg_temp.finish(ns,job,result-'hidden')='skipped';
  result := result||'{"preferenceApplied":true}';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"preferenceApplied":"true"},{"preferenceApplied":false},{"preferenceApplied":null},
    {"hidden":null},{"hidden":0},{"hidden":-1},{"hidden":3},{"hidden":4},{"hidden":"2"},{"hidden":1.5},
    {"candidates":113},{"preference":{"mode":"hide","term":"sponsored"}}]')
  LOOP
    ASSERT pg_temp.finish(ns,job,result||bad)='skipped',bad::text;
  END LOOP;
  ASSERT pg_temp.finish(ns,job,result-'route')='skipped';
  ASSERT pg_temp.finish(ns,job,result-'candidates')='skipped';
  ASSERT pg_temp.finish(ns,job,result)='found';
  profile := pg_temp.api(ns,ticket,'{"action":"brain"}');
  SELECT i->'activity' INTO STRICT prior FROM jsonb_array_elements(profile->'items') i WHERE i->>'id'=watch;
  ASSERT prior @> '[{"candidates":3,"hidden":2,"matches":1,"query":"wildlife cameras"}]';
  ASSERT prior::text !~ '(preference|sponsored)' AND pg_temp.api(ns,ticket)::text NOT LIKE '%"hidden"%';
  delivery := pg_temp.api(ns,ticket,'{}','inbox');
  ASSERT delivery @> '{"messages":[{"learned":true,"title":"Field guide","firstChat":"travel","chat":"gear"}]}';
  ASSERT delivery::text !~ '(preference|sponsored|hidden)';

  -- Clear explicitly. A later correction to a suspended watch cannot wake it.
  edit := edit||jsonb_build_object('preference',NULL,'revision',profile->'revision');
  profile := pg_temp.api(ns,ticket,edit);
  ASSERT profile ? 'items' AND profile::text NOT LIKE '%"preference"%';
  ASSERT (SELECT preference IS NULL FROM ratchet_private.radar_items WHERE id=watch::uuid);
  profile := pg_temp.api(ns,ticket,edit||jsonb_build_object('item',paused,'revision',profile->'revision',
    'preference','{"mode":"lower","term":"heavy"}'::jsonb));
  ASSERT profile @> '{"items":[{"query":"bag","intentPaused":true,"scout":false,"web":false,"nextRun":0,
    "preference":{"mode":"lower","term":"heavy"}}]}';
  ASSERT pg_temp.job(ns,paused) IS NULL;
  ASSERT pg_temp.api(ns,ticket,edit||jsonb_build_object('preference',boost,'revision',profile->'revision'))
    @> '{"items":[{"learned":true,"preference":{"mode":"boost","term":"macro"}}]}';
  PERFORM public.ratchet('delete-chat',ns,'travel','');
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE id=watch::uuid);
  ASSERT pg_temp.api(ns,ticket,'{}','inbox')->'messages'='[]'::jsonb;
  ASSERT (SELECT preference->>'term'='heavy' FROM ratchet_private.radar_items WHERE id=paused::uuid);
END $$;
ROLLBACK;
