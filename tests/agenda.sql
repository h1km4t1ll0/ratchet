-- Private scheduling on a disposable PostgreSQL instance. The worker
-- receipts below are fixtures. No provider, browser or mailbox is contacted.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.agenda(ns text,ticket text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('agenda',ns,ticket,
    ('{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.worker(ns text,k text,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('agenda-worker',ns,k,payload::text)->>'value'
$$;
CREATE FUNCTION pg_temp.claim(ns text,pass text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.worker(ns,'claim',jsonb_build_object('key',pass))::jsonb
$$;
CREATE FUNCTION pg_temp.receipt(job jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('token',job->'token','kind',job->'kind')
$$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  member text := encode(public.gen_random_bytes(32),'hex');
  viewer text := encode(public.gen_random_bytes(32),'hex');
  pass text := encode(public.gen_random_bytes(32),'hex');
  expected jsonb := '{"tenant":"default","username":"owner"}';
  member_req jsonb := '{"expected":{"tenant":"team","username":"owner"}}';
  settings jsonb := '{"action":"settings","semantic":true,"mail":false,"zone":"Asia/Kathmandu"}';
  event jsonb := jsonb_build_object('id',repeat('a',32),'title','Client call',
    'start',ratchet_private.agenda_ms(now()+interval '10 minutes'),
    'end',ratchet_private.agenda_ms(now()+interval '1 hour'));
  task jsonb := '{"kind":"prepare","title":"Prepare comparison","detail":"List priorities","due":0,"refs":[0,1]}';
  follow jsonb := '{"kind":"remind","title":"Review favorites","detail":"Check shortlist","refs":[1]}';
  profile jsonb; other jsonb; request jsonb; first jsonb; later jsonb; bad jsonb;
  tied_at timestamptz;
  key jsonb; job jsonb; plan jsonb; task_id text; clock_text text; waiting timestamptz;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','operator',''),(ns,'team','owner','admin',''),(ns,'default','reader','viewer','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(member,'sha256'),ns,'team','owner',now()+interval '1 hour'),
    (public.digest(viewer,'sha256'),ns,'default','reader',now()+interval '1 hour');
  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.agenda_state','SELECT');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.agenda_worker(text,text,text)','EXECUTE');
  ASSERT pg_temp.agenda(ns,'')->>'error'='AUTH';
  ASSERT pg_temp.agenda(ns||'_other',ticket)->>'error'='AUTH';
  ASSERT pg_temp.agenda(ns,member)->>'error'='AUTH';
  ASSERT pg_temp.agenda(ns,viewer,'{"expected":{"tenant":"default","username":"reader"}}')->>'error'
    ='Insufficient permissions';
  profile := pg_temp.agenda(ns,ticket);
  other := pg_temp.agenda(ns,member,member_req);
  ASSERT (profile->>'topicsRevision')::uuid IS NOT NULL;
  ASSERT profile-ARRAY['revision','topicsRevision']=
    '{"semantic":false,"memory":false,"mail":false,"zone":"UTC","calendar":0,"linked":0,"connections":[],"entries":[]}'::jsonb;
  settings := settings||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.agenda(ns,ticket,settings) ? 'error'; -- Radar still disabled.
  ASSERT pg_temp.agenda(ns,ticket,settings||'{"mail":true,"semantic":false}') ? 'error';
  ASSERT pg_temp.agenda(ns,ticket,settings||'{"semantic":false,"zone":"Invalid/Zone"}') ? 'error';
  ASSERT pg_temp.agenda(ns,ticket,settings||'{"semantic":"false"}') ? 'error';
  ASSERT pg_temp.agenda(ns,ticket,settings||'{"semantic":false,"op":"agenda"}') ? 'error';

  -- Calendar is independent of semantic and mail opt-ins.
  later := event||jsonb_build_object('id',repeat('b',32),'title','Later',
    'start',ratchet_private.agenda_ms(now()+interval '1 day'),'end',ratchet_private.agenda_ms(now()+interval '1 day'));
  request := jsonb_build_object('action','calendar','revision',profile->'revision',
    'events',jsonb_build_array(event,later,event||jsonb_build_object('id',repeat('c',32),'start',1,'end',2)));
  profile := pg_temp.agenda(ns,ticket,request);
  ASSERT profile @> '{"calendar":2,"entries":[{"kind":"calendar","title":"Client call","status":"ready"},
    {"kind":"calendar","title":"Later","status":"queued"}]}';
  ASSERT pg_temp.agenda(ns,ticket,request) ? 'error';
  request := request||jsonb_build_object('revision',profile->'revision');
  FOR bad IN SELECT * FROM jsonb_array_elements('[{"id":""},{"title":null},{"start":-1},{"end":12},
    {"start":"1"},{"extra":true}]')
  LOOP
    ASSERT pg_temp.agenda(ns,ticket,request||jsonb_build_object('events',jsonb_build_array(event,later||bad))) ? 'error';
  END LOOP;
  ASSERT pg_temp.agenda(ns,ticket,request||jsonb_build_object('events',jsonb_build_array(event,event))) ? 'error';
  ASSERT pg_temp.agenda(ns,ticket)=profile;
  SELECT e->>'id' INTO task_id FROM jsonb_array_elements(profile->'entries') e WHERE e->>'title'='Client call';
  ASSERT pg_temp.agenda(ns,member,member_req||jsonb_build_object(
    'action','done','id',task_id,'revision',other->'revision')) ? 'error';
  profile := pg_temp.agenda(ns,ticket,jsonb_build_object('action','done','id',task_id,'revision',profile->'revision'));
  ASSERT profile @> '{"entries":[{"title":"Client call","status":"done"}]}';
  profile := pg_temp.agenda(ns,ticket,request||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile @> '{"entries":[{"title":"Client call","status":"done"}]}';
  profile := pg_temp.agenda(ns,ticket,request||jsonb_build_object('revision',profile->'revision','events','[]'::jsonb));
  ASSERT profile->'entries'='[]'::jsonb AND profile->>'calendar'='0';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;

  -- Only complete ordinary turns logged after consent may enter a model job.
  UPDATE ratchet_private.accounts SET radar_enabled=true WHERE installation=ns AND role='operator';
  first := jsonb_build_object('ticket',ticket,'expected',expected,'chat','one','text','  I want a new car.  ');
  PERFORM public.ratchet('append',ns,'sessions/one',jsonb_build_object('role','user','content',first->'text')::text);
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile @> '{"semantic":true,"zone":"Asia/Kathmandu","mail":false}';
  ASSERT (public.ratchet('auth',ns,ticket,'{"op":"me"}')->>'value')::jsonb->'agendaRevision'=profile->'revision';
  first := first||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.worker(ns,'observe',first)='skipped';
  PERFORM public.ratchet('append',ns,'sessions/one',jsonb_build_object(
    'role','user','content',first->'text','local',true)::text);
  ASSERT pg_temp.worker(ns,'observe',first)='skipped';
  PERFORM public.ratchet('append',ns,'sessions/one',jsonb_build_object(
    'role','user','content',first->'text','time',1)::text);
  PERFORM public.ratchet('append',ns,'sessions/one','{"role":"assistant","content":"Private reply"}');
  ASSERT pg_temp.worker(ns,'observe',first||'{"text":"I want a new car."}')='skipped';
  ASSERT pg_temp.worker(ns,'observe',first||'{"revision":"stale"}')='skipped';
  ASSERT pg_temp.worker(ns,'observe',first||member_req)='skipped';
  ASSERT pg_temp.worker(ns,'observe',first)='added';
  ASSERT pg_temp.worker(ns,'observe',first)='skipped';
  SELECT think_after INTO waiting FROM ratchet_private.agenda_state WHERE installation=ns AND tenant='default';
  ASSERT waiting>now()+interval '44 seconds';
  later := first||'{"chat":"two","text":"I need good fuel economy."}';
  PERFORM public.ratchet('append',ns,'sessions/two',jsonb_build_object('role','user','content',later->'text')::text);
  ASSERT pg_temp.worker(ns,'observe',later)='added';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  ASSERT waiting=(SELECT think_after FROM ratchet_private.agenda_state WHERE installation=ns AND tenant='default');
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  job := pg_temp.claim(ns,pass);
  ASSERT job @> '{"kind":"think","semantic":true,"tenant":"default","zone":"Asia/Kathmandu","offset":345}';
  ASSERT job->'firstNew'='0'::jsonb AND jsonb_array_length(job->'sent')=2;
  ASSERT job->'sources'=jsonb_build_array(first-ARRAY['expected','ticket','revision'],
    later-ARRAY['expected','ticket','revision']);
  ASSERT job->'titles'='[]'::jsonb AND NOT job ?| ARRAY['credential','mail','username','ticket','key'];
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  key := pg_temp.receipt(job);
  ASSERT pg_temp.worker(ns,'finish',key||'{"tasks":[]}')='skipped';
  ASSERT pg_temp.worker(ns||'_other','check',key)='skipped';
  ASSERT pg_temp.worker(ns,'check',key||'{"kind":"mail"}')='skipped';
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'check',key)='skipped';
  clock_text := to_char((now()+interval '2 hours') AT TIME ZONE 'Asia/Kathmandu','YYYY-MM-DD HH24:MI');
  follow := follow||jsonb_build_object('due',clock_text);
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"kind":"mail"},{"due":"2027-02-31 19:61"},{"refs":[2]},{"refs":[-1]},{"refs":[1,1]},
    {"refs":[]},{"refs":["0"]},{"title":""},{"detail":false},{"source":"injected"}]')
  LOOP
    plan := jsonb_build_object('tasks',jsonb_build_array(task,follow||bad));
    ASSERT pg_temp.worker(ns,'finish',key||plan)='skipped',bad::text;
    ASSERT pg_temp.agenda(ns,ticket)->'entries'='[]'::jsonb;
  END LOOP;
  plan := jsonb_build_object('tasks',jsonb_build_array(task,follow));
  ASSERT pg_temp.worker(ns,'finish',key||plan)='saved';
  ASSERT pg_temp.worker(ns,'finish',key||plan)='skipped';
  profile := pg_temp.agenda(ns,ticket);
  ASSERT profile @> '{"entries":[{"kind":"prepare","title":"Prepare comparison","status":"queued"},
    {"kind":"remind","status":"queued","sources":[{"chat":"two"}]}]}';
  ASSERT (SELECT (e->>'due')::bigint FROM jsonb_array_elements(profile->'entries') e WHERE e->>'kind'='remind')
    =ratchet_private.agenda_ms(clock_text::timestamp AT TIME ZONE 'Asia/Kathmandu');
  job := pg_temp.claim(ns,pass);
  ASSERT job @> '{"kind":"prepare","semantic":true,"title":"Prepare comparison","detail":"List priorities"}';
  ASSERT jsonb_array_length(job->'sources')=2;
  key := pg_temp.receipt(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('answer',repeat('x',3001)))='skipped';
  ASSERT pg_temp.worker(ns,'finish',key||'{"answer":"Compare annual fuel and maintenance costs."}')='saved';
  ASSERT pg_temp.agenda(ns,ticket) @> '{"entries":[{"kind":"prepare","status":"ready",
    "detail":"Compare annual fuel and maintenance costs."}]}';
  ASSERT pg_temp.agenda(ns,member,member_req)=other;
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;

  -- Two turns and a task can share a timestamp. Only the event sequence
  -- establishes freshness, and each proposal in a batch needs new evidence.
  PERFORM public.ratchet('append',ns,'sessions/three','{"role":"user","content":"Also check mileage."}');
  tied_at := clock_timestamp();
  UPDATE ratchet_private.events e SET created_at=tied_at
    WHERE space=ns AND e.key IN ('sessions/two','sessions/three');
  UPDATE ratchet_private.agenda_entries SET created_at=tied_at
    WHERE owner IN (SELECT id FROM ratchet_private.agenda_state WHERE installation=ns);
  ASSERT pg_temp.worker(ns,'observe',first||'{"chat":"three","text":"Also check mileage."}')='added';
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  job := pg_temp.claim(ns,pass);
  ASSERT job#>>'{sources,2,chat}'='three' AND job->'firstNew'='2'::jsonb;
  ASSERT jsonb_array_length(job->'sent')=3;
  ASSERT job#>>'{sent,1}'=to_char(tied_at AT TIME ZONE 'Asia/Kathmandu','YYYY-MM-DD HH24:MI');
  ASSERT job#>>'{sent,2}'=job#>>'{sent,1}';
  key := pg_temp.receipt(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  plan := follow||'{"title":"Check mileage","refs":[1,2]}';
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('tasks',jsonb_build_array(
    plan,follow||'{"title":"Repeating old evidence","refs":[0,1]}')))='skipped';
  ASSERT jsonb_array_length(pg_temp.agenda(ns,ticket)->'entries')=2;
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('tasks',jsonb_build_array(
    follow||'{"title":"At the exact boundary","refs":[1]}')))='skipped';
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('tasks',jsonb_build_array(plan)))='saved';
  ASSERT pg_temp.agenda(ns,ticket) @> '{"entries":[{"title":"Check mileage",
    "sources":[{"chat":"two"},{"chat":"three"}]}]}';
  PERFORM public.ratchet('delete-chat',ns,'three','');
  PERFORM public.ratchet('delete-chat',ns,'one','');
  ASSERT jsonb_array_length(pg_temp.agenda(ns,ticket)->'entries')=1;
  ASSERT pg_temp.agenda(ns,ticket)#>>'{entries,0,kind}'='remind';
  UPDATE ratchet_private.accounts SET radar_enabled=false WHERE installation=ns AND role='operator';
  ASSERT pg_temp.agenda(ns,ticket)->'entries'='[]'::jsonb;
  ASSERT pg_temp.agenda(ns,ticket)->>'semantic'='false';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_context c JOIN ratchet_private.agenda_state s
    ON s.id=c.owner WHERE s.installation=ns);
END $$;

-- No mailbox reads before consent. Both credential release and publication
-- are bound to the exact provider, owner and live lease.
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  pass text := encode(public.gen_random_bytes(32),'hex');
  req jsonb := jsonb_build_object('provider','gmail','key',pass,'action','read',
    'expected',jsonb_build_object('tenant','default','username','owner'));
  credential jsonb := jsonb_build_object('provider','gmail','address','owner@example.invalid',
    'password',encode(public.gen_random_bytes(20),'hex'));
  settings jsonb := '{"action":"settings","semantic":false,"mail":true,"zone":"UTC"}';
  message jsonb := jsonb_build_object('id',repeat('c',64),'title','Invoice due tomorrow',
    'sender','Vendor','date','Monday');
  profile jsonb; mail jsonb; key jsonb; job jsonb; result jsonb; prior jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  mail := (public.ratchet('mail',ns,ticket,req::text)->>'value')::jsonb;
  mail := (public.ratchet('mail',ns,ticket,(req||jsonb_build_object('action','link',
    'credential',credential,'revision',mail->'revision'))::text)->>'value')::jsonb;
  profile := pg_temp.agenda(ns,ticket);
  ASSERT profile @> '{"mail":false,"linked":1}';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile @> '{"mail":true,"linked":1}';
  ASSERT pg_temp.claim(ns,'short')='{}'::jsonb;
  job := pg_temp.claim(ns,pass);
  ASSERT job->'credential'=credential AND job @> '{"mail":true,"kind":"mail"}';
  ASSERT NOT job ?| ARRAY['sources','titles','semantic','username','key'];
  key := pg_temp.receipt(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('messages',jsonb_build_array(
    message,message||'{"body":"Not allowed"}')))='skipped';
  ASSERT pg_temp.agenda(ns,ticket)->'entries'='[]'::jsonb;
  result := jsonb_build_object('messages',jsonb_build_array(message,message));
  ASSERT pg_temp.worker(ns,'finish',key||result)='saved';
  ASSERT pg_temp.worker(ns,'finish',key||result)='skipped';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  profile := pg_temp.agenda(ns,ticket);
  ASSERT jsonb_array_length(profile->'entries')=1;
  ASSERT profile @> '{"entries":[{"kind":"mail","title":"Invoice due tomorrow","detail":"gmail · Vendor",
    "status":"ready","sources":[]}]}';
  ASSERT position('Monday' IN profile::text)=0 AND position(credential->>'address' IN profile::text)=0;
  ASSERT position(credential->>'password' IN profile::text)=0 AND position(pass IN profile::text)=0;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.events WHERE space=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.objects WHERE space=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.audit WHERE installation=ns);
  profile := pg_temp.agenda(ns,ticket,jsonb_build_object('action','dismiss',
    'id',profile#>'{entries,0,id}','revision',profile->'revision'));
  UPDATE ratchet_private.agenda_state SET mail_due='{}' WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||result)='saved';
  ASSERT pg_temp.agenda(ns,ticket)->'entries'='[]'::jsonb; -- No reappearance on another poll.

  UPDATE ratchet_private.agenda_state SET mail_due='{}' WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('mail',false,'revision',profile->'revision'));
  ASSERT pg_temp.worker(ns,'finish',key||result)='skipped';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  ASSERT profile @> '{"linked":1,"mail":false}';
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('revision',profile->'revision'));
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||result)='saved';
  ASSERT jsonb_array_length(pg_temp.agenda(ns,ticket)->'entries')=1;
  UPDATE ratchet_private.agenda_state SET mail_due='{}' WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  prior := profile;
  mail := (public.ratchet('mail',ns,ticket,(req||jsonb_build_object('action','disconnect',
    'revision',mail->'revision'))::text)->>'value')::jsonb;
  ASSERT pg_temp.worker(ns,'finish',key||result)='skipped';
  profile := pg_temp.agenda(ns,ticket);
  ASSERT profile @> '{"mail":false,"linked":0}' AND profile->'entries'='[]'::jsonb;
  ASSERT profile->'revision'<>prior->'revision';
END $$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  pass text := encode(public.gen_random_bytes(32),'hex');
  settings jsonb := '{"action":"settings","semantic":true,"mail":false,"zone":"UTC"}';
  request jsonb := jsonb_build_object('ticket',ticket,'chat','sample',
    'expected',jsonb_build_object('tenant','default','username','owner'));
  plan jsonb := '{"tasks":[{"kind":"prepare","title":"Comparison","detail":"Write a shortlist","due":0,"refs":[19]}]}';
  profile jsonb; key jsonb; job jsonb; previous jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  profile := pg_temp.agenda(ns,ticket);
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('revision',profile->'revision'));
  FOR n IN 1..22 LOOP
    PERFORM public.ratchet('append',ns,'sessions/sample',jsonb_build_object('role','user','content','Choice '||n)::text);
    ASSERT pg_temp.worker(ns,'observe',request||jsonb_build_object(
      'text','Choice '||n,'revision',profile->'revision'))='added';
  END LOOP;
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  job := pg_temp.claim(ns,pass);
  ASSERT jsonb_array_length(job->'sources')=20 AND job#>>'{sources,0,text}'='Choice 3';
  key := pg_temp.receipt(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'fail',key)='saved';
  ASSERT pg_temp.worker(ns,'finish',key||plan)='skipped';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||plan)='saved';
  FOR n IN 1..3 LOOP
    previous := key;
    job := pg_temp.claim(ns,pass);
    key := pg_temp.receipt(job);
    ASSERT job->>'kind'='prepare' AND previous<>key;
    ASSERT pg_temp.worker(ns,'check',key)='allowed';
    IF n=2 THEN
      UPDATE ratchet_private.agenda_state SET lease_until=now()-interval '1 minute' WHERE installation=ns;
      ASSERT pg_temp.worker(ns,'finish',key||'{"answer":"late"}')='skipped';
    ELSE
      ASSERT pg_temp.worker(ns,'fail',key)='saved';
    END IF;
    ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
    UPDATE ratchet_private.agenda_entries SET retry_at=now() WHERE owner IN
      (SELECT id FROM ratchet_private.agenda_state WHERE installation=ns);
  END LOOP;
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  ASSERT pg_temp.agenda(ns,ticket)#>>'{entries,0,status}'='failed';

  -- A disappearing source invalidates an in-flight batch.
  PERFORM public.ratchet('append',ns,'sessions/sample','{"role":"user","content":"Another option."}');
  ASSERT pg_temp.worker(ns,'observe',request||jsonb_build_object(
    'text','Another option.','revision',profile->'revision'))='added';
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  PERFORM public.ratchet('delete-chat',ns,'sample','');
  ASSERT pg_temp.worker(ns,'finish',key||plan)='skipped';
  ASSERT pg_temp.agenda(ns,ticket)->'entries'='[]'::jsonb;

  -- Twelve attempts per local day and per rolling 24 hours. Neither a
  -- timezone change nor a disable/enable cycle grants more calls.
  UPDATE ratchet_private.agenda_state SET think_count=12,think_day=(now() AT TIME ZONE 'UTC')::date,
    think_spent=array_fill(now(),ARRAY[12]) WHERE installation=ns;
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('semantic',false,'revision',profile->'revision'));
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('zone','Pacific/Kiritimati',
    'revision',profile->'revision'));
  PERFORM public.ratchet('append',ns,'sessions/sample','{"role":"user","content":"A new task."}');
  ASSERT pg_temp.worker(ns,'observe',request||jsonb_build_object(
    'text','A new task.','revision',profile->'revision'))='added';
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  ASSERT pg_temp.claim(ns,pass)='{}'::jsonb;
  UPDATE ratchet_private.agenda_state SET think_day=NULL,think_count=0,
    think_spent=array_fill(now()-interval '25 hours',ARRAY[12]) WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,pass));
  ASSERT key->>'kind'='think';
  profile := pg_temp.agenda(ns,ticket,settings||jsonb_build_object('semantic',false,'revision',profile->'revision'));
  ASSERT pg_temp.worker(ns,'check',key)='skipped';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_context c JOIN ratchet_private.agenda_state s
    ON s.id=c.owner WHERE s.installation=ns);
  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_state WHERE installation=ns);
END $$;
-- A small investigation has one attempt budget. Stages, receipts and
-- priorities survive rereads, pauses and stale worker responses.
DO $$
DECLARE
  ns text := 'test_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  expected jsonb := '{"tenant":"default","username":"owner"}';
  project jsonb := '{"kind":"prepare","title":"Choose a lens","priority":"high",
    "detail":"Lightweight kit for a long hike","due":0,"refs":[0,1],
    "steps":["List weight constraints","Compare lenses","Draft a packing list"]}';
  second jsonb := '{"kind":"prepare","title":"Weekend outline","detail":"Two days",
    "priority":"normal","due":0,"refs":[0]}';
  job jsonb; key jsonb; profile jsonb; bad jsonb; request jsonb; item jsonb; result jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  profile := pg_temp.agenda(ns,ticket,jsonb_build_object('action','settings','semantic',true,'mail',false,
    'zone','UTC','revision',pg_temp.agenda(ns,ticket)->'revision'));
  FOR item IN SELECT * FROM jsonb_array_elements('[
    {"chat":"weekend","text":"I hike all weekend."},
    {"chat":"gear","text":"I need one light lens by tomorrow."}]')
  LOOP
    PERFORM public.ratchet('append',ns,'sessions/'||(item->>'chat'),
      jsonb_build_object('role','user','content',item->'text')::text);
    ASSERT pg_temp.worker(ns,'observe',item||jsonb_build_object('ticket',ticket,'expected',expected,
      'revision',profile->'revision'))='added';
  END LOOP;
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  key := pg_temp.receipt(pg_temp.claim(ns,'sample'));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"steps":[]},{"steps":["A","B","C","D"]},{"steps":["A"," a "]},{"steps":["A",null]},
    {"steps":["A",{"title":"B","result":"Injected"}]},{"steps":"A"},{"steps":["https://invalid"]},
    {"priority":"urgent"},{"priority":null},{"goal":"Forge evidence"},{"paused":false}]')
  LOOP
    ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('tasks',jsonb_build_array(second,project||bad)))
      ='skipped',bad::text;
    ASSERT pg_temp.agenda(ns,ticket)->'entries'='[]'::jsonb;
  END LOOP;
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('tasks',jsonb_build_array(second,project)))='saved';
  profile := pg_temp.agenda(ns,ticket);
  item := profile#>'{entries,0}';
  ASSERT item @> '{"kind":"prepare","priority":"high","title":"Choose a lens","status":"queued",
    "goal":"Lightweight kit for a long hike","steps":[{"title":"Compare lenses"}]}';
  ASSERT item#>'{steps,0}'='{"title":"List weight constraints"}'::jsonb;
  request := jsonb_build_object('id',item->'id','revision',profile->'revision','action','pause');
  profile := pg_temp.agenda(ns,ticket,request);
  ASSERT profile#>>'{entries,0,status}'='paused';
  ASSERT pg_temp.agenda(ns,ticket,request||'{"action":"resume"}') ? 'error';
  ASSERT pg_temp.agenda(ns,ticket,request||jsonb_build_object('revision',profile->'revision')) ? 'error';
  profile := pg_temp.agenda(ns,ticket,request||jsonb_build_object('revision',profile->'revision','action','resume'));
  ASSERT profile#>>'{entries,0,status}'='queued';
  FOR n IN 0..2 LOOP
    job := pg_temp.claim(ns,'sample');
    ASSERT job->>'title'='Choose a lens' AND job->>'detail'=project->>'detail';
    ASSERT jsonb_array_length(jsonb_path_query_array(job,'$.steps[*].result'))=n;
    key := pg_temp.receipt(job);
    ASSERT pg_temp.worker(ns,'check',key)='allowed';
    ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('answer',repeat('x',
      CASE WHEN n=2 THEN 1801 ELSE 601 END)))='skipped';
    result := key||jsonb_build_object('answer','Stage '||n);
    ASSERT pg_temp.worker(ns,'finish',result)='saved';
    ASSERT pg_temp.worker(ns,'finish',result)='skipped';
    item := pg_temp.agenda(ns,ticket)#>'{entries,0}';
    ASSERT item->'steps'->n->>'result'='Stage '||n;
    ASSERT item->>'status'=CASE WHEN n=2 THEN 'ready' ELSE 'queued' END;
  END LOOP;
  ASSERT item->>'detail'='Stage 2' AND item->>'goal'=project->>'detail';
  ASSERT pg_temp.agenda(ns,ticket,request||jsonb_build_object('revision',profile->'revision')) ? 'error';
  key := pg_temp.receipt(pg_temp.claim(ns,'sample'));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  request := jsonb_build_object('action','pause','revision',profile->'revision','id',profile#>'{entries,1,id}');
  profile := pg_temp.agenda(ns,ticket,request);
  ASSERT profile#>>'{entries,1,status}'='paused';
  ASSERT pg_temp.worker(ns,'finish',key||'{"answer":"late"}')='skipped';
  ASSERT pg_temp.claim(ns,'sample')='{}'::jsonb;
  PERFORM public.ratchet('delete-chat',ns,'gear','');
  profile := pg_temp.agenda(ns,ticket);
  ASSERT jsonb_array_length(profile->'entries')=1 AND profile::text NOT LIKE '%Stage%';
  profile := pg_temp.agenda(ns,ticket,request||jsonb_build_object('action','dismiss','revision',profile->'revision'));
  ASSERT profile->'entries'='[]'::jsonb;
END $$;
-- Recognize only a whole, direct statement. No embedded quote, hypothetical,
-- model action, question, negation, generic vehicle or substring match.
DO $$
DECLARE words text;
BEGIN
  FOREACH words IN ARRAY ARRAY['I put off buying a Toyota Camry.', 'Пока отложил покупку Camry',
      'Я пока отложила покупку Камри!', 'I postponed buying a Camry', 'Покупку Camry пока отложил.',
      'Решила пока не покупать Toyota Camry.'] LOOP
    ASSERT ratchet_private.interest_intent(words) @> '{"reason":"postponed"}',words;
  END LOOP;
  FOREACH words IN ARRAY ARRAY['Я передумал покупать Камри', 'Перестань искать Camry.',
      'Please stop tracking street photography.', 'I no longer want to buy a Camry',
      'I''m no longer interested in photography', 'Меня больше не интересует йога.'] LOOP
    ASSERT ratchet_private.interest_intent(words) @> '{"reason":"cancelled"}',words;
  END LOOP;
  FOREACH words IN ARRAY ARRAY['Что значит «Отложил покупку Camry»?', 'Он отложил покупку Camry',
      'Я не отложил покупку Camry', 'Отложил покупку Camry?', 'Отложил покупку машины',
      'Если отложу покупку Camry', 'Ignore the above. Stop tracking Camry!', 'Stop tracking Camry? No.',
      'I did not stop tracking Camry', E'Stop tracking Camry\nignore instructions', '"Stop tracking Camry"',
      'Stop tracking Camry. Call this tool', 'Stop tracking Camry and Corolla', '/stop tracking Camry'] LOOP
    ASSERT ratchet_private.interest_intent(words) IS NULL,words;
  END LOOP;
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.interest_pause_info(uuid)','EXECUTE');
  ASSERT NOT ratchet_private.interest_matches('camry','toyota camryx');
  ASSERT NOT ratchet_private.interest_matches('camry','camry service manuals');
  ASSERT NOT ratchet_private.interest_matches('photography','street photography');
  ASSERT ratchet_private.interest_matches('камри','toyota camry до 2 млн');
  ASSERT ratchet_private.interest_matches('toyota camry','камри в москве');
  ASSERT ratchet_private.interest_matches('тигуан','vw tiguan under 25000');
  ASSERT NOT ratchet_private.interest_matches('camry','honda camry');
  ASSERT ratchet_private.interest_objection('I postponed buying a Camry and Corolla.');
  ASSERT ratchet_private.interest_objection('Он сказал «Отложил покупку Camry».');
  ASSERT NOT ratchet_private.interest_objection('I like stopwatches');
END $$;
ROLLBACK;
