-- Only the engine can inspect historical user messages and import a quote.
-- Run on a disposable PostgreSQL 16 instance.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.history(ns text,ticket text,payload jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('radar-history',ns,ticket,payload::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.profile(ns text,ticket text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('auth',ns,ticket,
    ('{"op":"radar","action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb
      ||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.observe(ns text,ticket text,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-add',ns,ticket,payload::text)->>'value'
$$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  secondary text := encode(public.gen_random_bytes(32),'hex');
  viewer text := encode(public.gen_random_bytes(32),'hex');
  source text := '  I want to buy Toyota Camry.  ';
  raw text := jsonb_build_object('role','user','content',source,'time',123)::text||chr(10);
  req jsonb := '{"expected":{"tenant":"default","username":"owner"},"cursor":""}';
  team jsonb := '{"expected":{"tenant":"team","username":"owner"},"cursor":""}';
  add_req jsonb := '{"expected":{"tenant":"default","username":"owner"},
    "topic":"Toyota Camry","query":"toyota camry","chat":"one"}';
  empty_page jsonb := '{"messages":[],"cursor":""}';
  profile jsonb; page jsonb; other jsonb; bad jsonb; exact jsonb; edit jsonb;
  first_id text; newer_id text; team_id text; local_id text; saved text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin',''),(ns,'team','owner','operator',''),(ns,'default','reader','viewer','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(secondary,'sha256'),ns,'team','owner',now()+interval '1 hour'),
    (public.digest(viewer,'sha256'),ns,'default','reader',now()+interval '1 hour');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.radar_history(text,text,jsonb)','EXECUTE');
  PERFORM public.ratchet('append',ns,'sessions/one',raw);
  SELECT seq::text INTO first_id FROM ratchet_private.events WHERE space=ns;
  PERFORM public.ratchet('append',ns||':team','sessions/one',raw);
  SELECT seq::text INTO team_id FROM ratchet_private.events WHERE space=ns||':team';
  PERFORM public.ratchet('append',ns,'sessions/two','{"role":"user","content":"Как выбрать машину?"}');
  SELECT seq::text INTO newer_id FROM ratchet_private.events WHERE space=ns AND key='sessions/two';
  PERFORM public.ratchet('append',ns,'sessions/deleted',raw);
  PERFORM public.ratchet('delete-chat',ns,'deleted','');
  PERFORM public.ratchet('append',ns,'sessions/mission',raw);
  PERFORM public.ratchet('append',ns,'sessions/job-routine',raw);
  PERFORM public.ratchet('append',ns,'sessions/invalid/name',raw);
  PERFORM public.ratchet('append',ns,'memory',raw);
  INSERT INTO ratchet_private.events(space,key,value) VALUES(ns,'sessions/orphan',raw);
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"role":"assistant"},{"role":"action"},{"role":"system"},{"role":"tool"},
    {"device":"screen"},{"local":true},{"localOnly":true},{"job":"j1"},{"taskRun":"mission"},
    {"decision":"yes"},{"intent":"schedule"},{"time":{}},{"content":1},{"content":"   /links"},
    {"content":""},{"content":null}]')
  LOOP
    PERFORM public.ratchet('append',ns,'sessions/one',(raw::jsonb||bad)::text);
  END LOOP;
  PERFORM public.ratchet('append',ns,'sessions/one','{malformed');
  PERFORM public.ratchet('append',ns,'sessions/one','{"role":"assistant","role":"user","content":"duplicate"}');
  PERFORM public.ratchet('append',ns,'sessions/one','{"role":"user","content":"\u0000"}');
  PERFORM public.ratchet('append',ns,'sessions/one',raw||raw);
  PERFORM public.ratchet('append',ns,'sessions/one',jsonb_build_object('role','user','content',repeat('x',281))::text);
  PERFORM public.ratchet('append',ns,'sessions/one',raw||repeat(' ',8192));
  PERFORM public.ratchet('append',ns,'sessions/one',(raw::jsonb||'{"local":true}')::text);
  SELECT max(seq)::text INTO local_id FROM ratchet_private.events WHERE space=ns;

  profile := pg_temp.profile(ns,ticket);
  req := req||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.history(ns,ticket,req) ? 'error'; -- Before consent.
  ASSERT pg_temp.history(ns,'',req)->>'error'='AUTH';
  ASSERT pg_temp.history(ns||'_other',ticket,req)->>'error'='AUTH';
  ASSERT pg_temp.history(ns,secondary,req)->>'error'='AUTH';
  ASSERT pg_temp.history(ns,viewer,req||'{"expected":{"tenant":"default","username":"reader"}}')->>'error'
    ='Insufficient permissions';
  profile := pg_temp.profile(ns,ticket,jsonb_build_object('action','enable','revision',profile->'revision'));
  ASSERT pg_temp.history(ns,ticket,req) ? 'error'; -- Stale.
  req := req||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.history(ns,ticket,req-'cursor') ? 'error';
  ASSERT pg_temp.history(ns,ticket,req-'revision') ? 'error';
  ASSERT pg_temp.history(ns,ticket,req-'expected')->>'error'='AUTH';
  ASSERT pg_temp.profile(ns,ticket,req||'{"action":"history"}') ? 'error'; -- No raw events via auth.
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"cursor":"0"},{"cursor":"-1"},{"cursor":"01"},{"cursor":"9223372036854775808"},{"cursor":1},
    {"cursor":null},{"cursor":"1.0"},{"cursor":true},{"event":"1"},{"other":1}]')
  LOOP
    ASSERT pg_temp.history(ns,ticket,req||bad) ? 'error',bad::text;
  END LOOP;
  ASSERT pg_temp.history(ns,ticket,(req-'cursor')||'{"event":""}') ? 'error';
  ASSERT pg_temp.history(ns,ticket,(req-'cursor')||'{"event":1}') ? 'error';
  page := pg_temp.history(ns,ticket,req);
  ASSERT page=jsonb_build_object('messages',jsonb_build_array(
    jsonb_build_object('chat','two','event',newer_id,'text','Как выбрать машину?'),
    jsonb_build_object('chat','one','event',first_id,'text',source)),'cursor',''),page::text;
  exact := (req-'cursor')||jsonb_build_object('event',first_id);
  ASSERT pg_temp.history(ns,ticket,exact)=(page#-'{messages,0}');
  ASSERT pg_temp.history(ns,ticket,exact||jsonb_build_object('event',team_id))=empty_page;
  ASSERT pg_temp.history(ns,ticket,exact||jsonb_build_object('event',local_id))=empty_page;
  ASSERT pg_temp.profile(ns,ticket)=profile;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';

  other := pg_temp.profile(ns,secondary,team-'cursor');
  other := pg_temp.profile(ns,secondary,(team-'cursor')||jsonb_build_object(
    'action','enable','revision',other->'revision'));
  team := team||jsonb_build_object('revision',other->'revision');
  ASSERT pg_temp.history(ns,secondary,team)=jsonb_build_object('messages',
    jsonb_build_array(jsonb_build_object('chat','one','event',team_id,'text',source)),'cursor','');

  -- A full page of excluded messages still yields a usable older cursor.
  INSERT INTO ratchet_private.events(space,key,value)
    SELECT ns,'sessions/one','{"role":"assistant","content":"ignored"}' FROM generate_series(1,500);
  other := pg_temp.history(ns,ticket,req);
  ASSERT other->'messages'='[]'::jsonb AND other->>'cursor' ~ '^[1-9][0-9]*$';
  ASSERT pg_temp.history(ns,ticket,req||jsonb_build_object('cursor',other->'cursor'))=page;
  ASSERT pg_temp.history(ns,ticket,exact)=(page#-'{messages,0}');

  -- A copied quote must match its original event byte for byte, including
  -- the spaces. The same text from a different tenant cannot authorize it.
  add_req := add_req||exact||jsonb_build_object('source',source);
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"revision":"stale"},{"chat":"two"},{"event":1},{"event":null},{"event":"01"},{"event":""},
    {"source":"I want to buy Toyota Camry."},{"refine":"unexpected"},{"extra":"value"}]')
  LOOP
    ASSERT pg_temp.observe(ns,ticket,add_req||bad)='skipped',bad::text;
  END LOOP;
  ASSERT pg_temp.observe(ns,ticket,add_req||jsonb_build_object('event',team_id))='skipped';
  ASSERT pg_temp.observe(ns,ticket,add_req||jsonb_build_object('event',local_id))='skipped';
  ASSERT public.ratchet('radar-hint',ns,ticket,(add_req||jsonb_build_object(
    'fingerprint',repeat('c',64)))::text)->>'value'='skipped';
  ASSERT pg_temp.profile(ns,ticket)=profile;
  ASSERT pg_temp.observe(ns,ticket,add_req)='added';
  ASSERT pg_temp.observe(ns,ticket,add_req)='skipped';
  profile := pg_temp.profile(ns,ticket);
  ASSERT profile#>>'{items,0,source}'=source AND jsonb_array_length(profile->'items')=1;
  ASSERT pg_temp.history(ns,ticket,exact) ? 'error'; -- A confirmation rotates the revision.
  saved := profile#>>'{items,0,id}';
  edit := jsonb_build_object('action','dismiss','revision',profile->'revision','item',saved);
  profile := pg_temp.profile(ns,ticket,edit);
  ASSERT pg_temp.observe(ns,ticket,add_req||jsonb_build_object('revision',profile->'revision'))='skipped';
  profile := pg_temp.profile(ns,ticket,jsonb_build_object('action','reset','revision',profile->'revision'));
  profile := pg_temp.profile(ns,ticket,jsonb_build_object('action','enable','revision',profile->'revision'));
  PERFORM public.ratchet('delete-chat',ns,'one','');
  PERFORM public.ratchet('append',ns,'sessions/one',raw);
  exact := exact||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.history(ns,ticket,exact)=empty_page;
  ASSERT pg_temp.observe(ns,ticket,add_req||exact)='skipped'; -- Reused chat ID, different event.
  UPDATE ratchet_private.sessions SET expires=now()-interval '1 minute' WHERE hash=public.digest(ticket,'sha256');
  ASSERT pg_temp.history(ns,ticket,exact)->>'error'='AUTH';
END $$;

-- Rattle resolves the matching vehicle before submitting a refinement.
-- PostgreSQL must still bind the same owner, both chats and the old phrase.
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  add_req jsonb := '{"expected":{"tenant":"default","username":"owner"},
    "topic":"Toyota Camry","query":"toyota camry","chat":"one","source":"Considering a Toyota Camry."}';
  profile jsonb; earlier jsonb; later jsonb; job jsonb; victim text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  FOREACH victim IN ARRAY ARRAY['one','two'] LOOP
    PERFORM public.ratchet('append',ns,'sessions/one','{"role":"user","content":"Considering a Toyota Camry."}');
    PERFORM public.ratchet('append',ns,'sessions/two','{"role":"user","content":"Camry under 25000."}');
    profile := pg_temp.profile(ns,ticket);
    ASSERT pg_temp.observe(ns,ticket,add_req||jsonb_build_object('revision',profile->'revision'))='added';
    profile := pg_temp.profile(ns,ticket);
    earlier := profile->'items'->0;
    job := (public.ratchet('radar-due',ns,'','')->>'value')::jsonb->0;
    later := add_req||jsonb_build_object('revision',profile->'revision','refine',earlier->'id',
      'chat','two','query','toyota camry under 25000','source','Camry under 25000.');
    ASSERT pg_temp.observe(ns,ticket,later||'{"query":"honda civic under 25000"}')='skipped';
    ASSERT pg_temp.observe(ns,ticket,later||'{"chat":"gone"}')='skipped';
    ASSERT pg_temp.observe(ns,ticket,later||'{"expected":{"tenant":"other","username":"owner"}}')='skipped';
    ASSERT pg_temp.observe(ns,ticket,later)='added';
    profile := pg_temp.profile(ns,ticket);
    ASSERT jsonb_array_length(profile->'items')=1 AND profile#>'{items,0,id}'=earlier->'id';
    ASSERT profile @> '{"items":[{"firstChat":"one","firstSource":"Considering a Toyota Camry.",
      "chat":"two","source":"Camry under 25000.","query":"toyota camry under 25000"}]}';
    ASSERT public.ratchet('radar-finish',ns,job->>'id',
      jsonb_build_object('token',job->'token')::text)->>'value'='skipped';
    PERFORM public.ratchet('delete-chat',ns,victim,'');
    ASSERT pg_temp.profile(ns,ticket)->'items'='[]'::jsonb;
  END LOOP;
END $$;
ROLLBACK;
