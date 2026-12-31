-- Only for disposable PostgreSQL instances. All records and browser results are fixtures.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.api(ns text,ticket text,op text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet(op,ns,ticket,(
    '{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||
    CASE WHEN op='auth' THEN '{"op":"radar"}'::jsonb ELSE '{}'::jsonb END||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.settings(ns text,ticket text,memory boolean)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','settings','semantic',true,
    'memory',memory,'mail',false,'zone','UTC','revision',pg_temp.api(ns,ticket,'agenda')->'revision'))
$$;
CREATE FUNCTION pg_temp.worker(ns text,k text,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('agenda-worker',ns,k,payload::text)->>'value'
$$;
CREATE FUNCTION pg_temp.message(ns text,ticket text,channel text,words text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.ratchet('append',ns,'sessions/'||channel,jsonb_build_object('role','user','content',words)::text);
  ASSERT pg_temp.worker(ns,'observe',jsonb_build_object('ticket',ticket,'chat',channel,'text',words,
    'expected','{"tenant":"default","username":"owner"}'::jsonb,
    'revision',pg_temp.api(ns,ticket,'agenda')->'revision'))='added';
END $$;
CREATE FUNCTION pg_temp.think(ns text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE job jsonb;
BEGIN
  UPDATE ratchet_private.agenda_state SET think_after=now() WHERE installation=ns;
  job := pg_temp.worker(ns,'claim','{"key":"sample"}')::jsonb;
  ASSERT job->>'kind'='think';
  RETURN job;
END $$;
CREATE FUNCTION pg_temp.token(job jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('kind',job->'kind','token',job->'token')
$$;
CREATE FUNCTION pg_temp.dues(ns text,watch text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT row FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) row
    WHERE row->>'id'=watch
$$;

DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  job jsonb;
  profile jsonb;
  first_quote text := 'Lighter cameras for my next trip';
  last_quote text := 'Wildlife lenses for forest hikes';
  proposal jsonb := '{"tasks":[],"watch":{"query":"wildlife cameras","refs":[1,0]}}';
  link jsonb := '{"title":"Field test","url":"https://photography.org/camera","site":"photography.org",
    "excerpt":"Comparison","reason":"Two lightweight options."}';
  delivery jsonb;
  watch text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true),(ns,'default','other','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  profile := pg_temp.api(ns,ticket,'agenda');
  ASSERT profile->'memory'='false';
  ASSERT pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','settings','memory',true,'semantic',false,
    'mail',false,'zone','UTC','revision',profile->'revision')) ? 'error';
  ASSERT pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','settings','memory','true','semantic',true,
    'mail',false,'zone','UTC','revision',profile->'revision')) ? 'error';
  ASSERT pg_temp.settings(ns,ticket,false) @> '{"semantic":true,"memory":false}';
  PERFORM pg_temp.message(ns,ticket,'first',first_quote);
  PERFORM pg_temp.message(ns,ticket,'second',last_quote);
  job := pg_temp.think(ns);
  ASSERT NOT job ? 'memory';
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||proposal)='saved';
  ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb;

  -- Ignore weak, paused, foreign/private topics. Never send titles, URLs or evidence from an old watch.
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat,scout_excluded)
    VALUES(ns,'default','owner','Tripod','tripod','Other context','first',false),
      (ns,'default','owner','Old','paused','Other context','first',true),
      (ns,'default','other','Private','foreign','Other context','first',false);
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat,fingerprint)
    VALUES(ns,'default','owner','Weak','weak','Other context','first',public.digest('old','sha256'));
  ASSERT pg_temp.settings(ns,ticket,true) @> '{"semantic":true,"memory":true}';
  PERFORM pg_temp.message(ns,ticket,'third','Wildlife photography on foot');
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[{"topic":"tripod","useful":0,"skipped":0,"ignored":0}]'::jsonb;
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  profile := pg_temp.api(ns,ticket,'agenda');
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||'{"tasks":[],"watch":{"query":"wildlife cameras","refs":[2,0]}}')='saved';
  ASSERT pg_temp.api(ns,ticket,'agenda')->'topicsRevision'<>profile->'topicsRevision';
  ASSERT pg_temp.api(ns,ticket,'agenda')->'revision'=profile->'revision';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||proposal)='skipped';
  profile := pg_temp.api(ns,ticket,'auth');
  ASSERT profile @> '{"items":[{"learned":true,"topic":"wildlife cameras","query":"wildlife cameras",
    "firstChat":"first","firstSource":"Lighter cameras for my next trip",
    "chat":"third","source":"Wildlife photography on foot","web":false,"scout":false}]}';
  SELECT e->>'id' INTO STRICT watch FROM jsonb_array_elements(profile->'items') e WHERE e ? 'learned';
  job := pg_temp.dues(ns,watch);
  ASSERT job @> '{"learned":true,"web":false,"scout":false}';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';

  -- The daily web grant is independent. A real search still needs the worker's single use permission.
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','scout','enabled',true,'zone','UTC',
    'hour',0,'revision',profile->'revision'));
  job := pg_temp.dues(ns,watch);
  ASSERT job @> '{"learned":true,"web":true,"scout":true}';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';
  ASSERT public.ratchet('radar-finish',ns,watch,(link||jsonb_build_object('token',job->'token'))::text)->>'value'='found';
  delivery := pg_temp.api(ns,ticket,'inbox')#>'{messages,0}';
  ASSERT delivery @> '{"learned":true,"topic":"wildlife cameras","firstChat":"first","chat":"third"}';
  ASSERT pg_temp.api(ns,ticket,'inbox',jsonb_build_object('action','vote','id',delivery->'id','vote',1))
    @> '{"messages":[{"vote":1}]}';

  -- Context rolls over, but the topic and counts remain. A pause makes the topic ineligible.
  FOR n IN 1..21 LOOP PERFORM pg_temp.message(ns,ticket,'later','Choice number '||n); END LOOP;
  job := pg_temp.think(ns);
  ASSERT jsonb_array_length(job->'sources')=20 AND job::text NOT LIKE '%on foot%';
  ASSERT job->'memory' @> '[{"topic":"wildlife cameras","useful":1,"skipped":0,"ignored":0}]';
  ASSERT NOT (job::text ~ '(Field test|photography.org|Other context|foreign|weak)');
  profile := pg_temp.api(ns,ticket,'auth');
  ASSERT pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','web','enabled',false,'item',watch,
    'revision',profile->'revision')) @> '{"items":[{"learned":true,"web":false}]}';
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='skipped';
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[{"topic":"tripod","useful":0,"skipped":0,"ignored":0}]'::jsonb;
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';

  -- A late receipt cannot reconstruct a topic forgotten or deleted after it left the recent window.
  PERFORM public.ratchet('delete-chat',ns,'third','');
  ASSERT pg_temp.api(ns,ticket,'inbox')->'messages'='[]'::jsonb;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes WHERE item=watch::uuid);
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||'{"tasks":[]}')='saved'; -- Paused topic was not in memory.
  PERFORM pg_temp.message(ns,ticket,'later','Compare more brands next month');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  PERFORM public.ratchet('delete-chat',ns,'first','');
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||'{"tasks":[]}')='skipped';
  ASSERT pg_temp.think(ns)->'memory'='[]'::jsonb;
END $$;

DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  job jsonb;
  profile jsonb;
  valid jsonb := '{"query":"night photography","refs":[0,1]}';
  bad jsonb;
  watch text;
  proposal jsonb;
  link jsonb := '{"title":"Night photos","url":"https://photos.org/night","site":"photos.org",
    "excerpt":"New camera","reason":"Low light"}';
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','admin','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  ASSERT pg_temp.settings(ns,ticket,true)->'memory'='true';
  PERFORM pg_temp.message(ns,ticket,'a','Night hikes in winter');
  PERFORM pg_temp.message(ns,ticket,'b','Photography in low light');
  PERFORM pg_temp.message(ns,ticket,'a','Photography in the woods');
  PERFORM pg_temp.message(ns,ticket,'c','Night hikes in winter!');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT NOT has_function_privilege('ratchet_api',
    'ratchet_private.learn_interest(ratchet_private.agenda_state,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('ratchet_api',
    'ratchet_private.interests_snapshot(ratchet_private.agenda_state)','EXECUTE');
  -- Validate watch inputs separately. The client cannot provide owner, quotes, links, actions or permissions.
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"query":"night"}, {"query":"night   photography"}, {"query":"night photography!"},
    {"query":"night photography photography"}, {"query":"night camera"}, {"query":"night hikes"},
    {"query":"low light"}, {"query":"https://photos.org/night"},{"query":null},
    {"refs":[1,1]}, {"refs":[0,2]}, {"refs":[0,3],"query":"night hikes"}, {"refs":[0,4]},
    {"refs":[0,-1]}, {"refs":[1]}, {"refs":[0,1,2]}, {"refs":["0",1]}, {"refs":[true,1]}, {"refs":false},
    {"chat":"other"}, {"topic":"other"}, {"username":"other"}, {"web":true}, {"scout":true},
    {"url":"https://photos.org/"}, {"source":"Someone else"}]')
  LOOP
    PERFORM ratchet_private.learn_interest(a,valid||bad) FROM ratchet_private.agenda_state a WHERE installation=ns;
    ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb,bad::text;
  END LOOP;
  proposal := jsonb_build_object('tasks',jsonb_build_array(jsonb_build_object('title','Pack lights',
    'detail','Get batteries','kind','remind','due',ratchet_private.agenda_ms(now()+interval '3 days'),
    'refs','[0]'::jsonb)),'watch',valid||'{"query":"not supported"}');
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||proposal)='saved';
  ASSERT pg_temp.api(ns,ticket,'agenda') @> '{"entries":[{"title":"Pack lights","status":"queued"}]}';
  ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb;

  -- A new turn cannot justify a replay of two previously consumed messages.
  PERFORM pg_temp.message(ns,ticket,'d','Night photography classes');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||jsonb_build_object('tasks','[]'::jsonb,'watch',valid))='saved';
  ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb;
  PERFORM pg_temp.message(ns,ticket,'e','Next night in the mountains');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  proposal := '{"tasks":[],"watch":{"query":"night photography","refs":[1,5]}}';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||proposal)='saved';
  profile := pg_temp.api(ns,ticket,'auth');
  ASSERT jsonb_array_length(profile->'items')=1;
  watch := profile#>>'{items,0,id}';
  PERFORM pg_temp.message(ns,ticket,'f','Night hikes are fun');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||
    '{"tasks":[],"watch":{"query":"night photography","refs":[1,6]}}')='saved';
  ASSERT pg_temp.api(ns,ticket,'auth')=profile;

  -- Explicit dismissal during a model request retires its lease and mutes later proposals.
  PERFORM pg_temp.message(ns,ticket,'g','Night hikes can get cold');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','dismiss','item',watch,
    'revision',profile->'revision'));
  ASSERT profile->'items'='[]'::jsonb;
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||proposal)='skipped';
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[]'::jsonb;
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||
    '{"tasks":[],"watch":{"query":"Night Photography","refs":[1,7]}}')='saved';
  ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb;

  -- Unicode literal matching, recorded after the second account-specific permission.
  PERFORM pg_temp.message(ns,ticket,'ru1','Люблю смотреть на северное сияние');
  PERFORM pg_temp.message(ns,ticket,'ru2','Где можно снять сияние зимой');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||
    '{"tasks":[],"watch":{"query":"северное сияние","refs":[8,9]}}')='saved';
  profile := pg_temp.api(ns,ticket,'auth');
  ASSERT profile @> '{"items":[{"learned":true,"query":"северное сияние"}]}';
  watch := profile#>>'{items,0,id}';
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Hikes','hikes','Night hikes in winter','a');
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','scout','enabled',true,'zone','UTC',
    'hour',0,'revision',profile->'revision'));
  job := pg_temp.dues(ns,watch);
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  PERFORM pg_temp.message(ns,ticket,'last','Next weekend');
  proposal := pg_temp.token(pg_temp.think(ns));
  ASSERT pg_temp.worker(ns,'check',proposal)='allowed';
  ASSERT pg_temp.settings(ns,ticket,false) @> '{"semantic":true,"memory":false}';
  ASSERT pg_temp.worker(ns,'finish',proposal||'{"tasks":[]}')='skipped';
  ASSERT public.ratchet('radar-finish',ns,watch,(link||jsonb_build_object('token',job->'token'))::text)->>'value'
    ='skipped';
  profile := pg_temp.api(ns,ticket,'auth');
  ASSERT jsonb_array_length(profile->'items')=1 AND profile#>>'{items,0,query}'='hikes';
  ASSERT NOT pg_temp.think(ns) ? 'memory';
END $$;

-- No inference from mere delivery or silence unless the user enabled passive feedback.
DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  job jsonb;
  profile jsonb;
  watch text;
  message_id text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','admin','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  ASSERT pg_temp.settings(ns,ticket,true)->'memory'='true';
  PERFORM pg_temp.message(ns,ticket,'left','Northern lights season');
  PERFORM pg_temp.message(ns,ticket,'right','Tonight the lights are bright');
  job := pg_temp.think(ns);
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||
    '{"tasks":[],"watch":{"query":"northern lights","refs":[0,1]}}')='saved';
  watch := pg_temp.api(ns,ticket,'auth')#>>'{items,0,id}';
  job := pg_temp.dues(ns,watch);
  ASSERT public.ratchet('radar-finish',ns,watch,(jsonb_build_object('token',job->'token')||
    '{"title":"Night sky","site":"news.ycombinator.com","url":"https://news.ycombinator.com/item?id=9",
      "reason":"Similar topic","excerpt":""}')::text)->>'value'='found';
  profile := pg_temp.api(ns,ticket,'inbox');
  message_id := profile#>>'{messages,0,id}';
  ASSERT pg_temp.api(ns,ticket,'inbox',jsonb_build_object('action','passive','enabled',true,
    'revision',profile->'revision'))->'passive'='true';
  PERFORM pg_temp.api(ns,ticket,'inbox',jsonb_build_object('action','expose','id',message_id));
  PERFORM pg_temp.message(ns,ticket,'new','Tomorrow looks cloudy');
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[{"topic":"northern lights","useful":0,"skipped":0,"ignored":0}]'::jsonb;
  UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '25 hours' WHERE id=message_id::uuid;
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='skipped';
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[{"topic":"northern lights","useful":0,"skipped":0,"ignored":1}]'::jsonb;
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  profile := pg_temp.api(ns,ticket,'inbox');
  ASSERT pg_temp.api(ns,ticket,'inbox',jsonb_build_object('action','passive','enabled',false,
    'revision',profile->'revision'))->'passive'='false';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||'{"tasks":[]}')='skipped';
  ASSERT pg_temp.api(ns,ticket,'inbox',jsonb_build_object('action','vote','id',message_id,'vote',-1))
    @> '{"messages":[{"vote":-1}]}';
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[{"topic":"northern lights","useful":0,"skipped":1,"ignored":0}]'::jsonb;
  ASSERT pg_temp.worker(ns,'check',pg_temp.token(job))='allowed';
  ASSERT pg_temp.worker(ns,'finish',pg_temp.token(job)||'{"tasks":[]}')='saved';

  -- Withdrawal cascades to watches, saved feedback, inbox messages and browser leases.
  profile := pg_temp.api(ns,ticket,'agenda');
  ASSERT pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','settings','semantic',false,'mail',false,
    'zone','UTC','revision',profile->'revision')) @> '{"semantic":false,"memory":false}';
  ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb;
  ASSERT pg_temp.api(ns,ticket,'inbox')->'messages'='[]'::jsonb;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes WHERE item=watch::uuid);
END $$;
-- A newer instruction takes precedence over an old plan, even when a
-- model is already working and the daily budget cannot buy a new call.
DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  plan jsonb := '{"tasks":[{"kind":"prepare","title":"Compare lenses","detail":"Weight limit",
      "steps":["Estimate weight","Make a shortlist"],"due":0,"refs":[0,1]}],
      "watch":{"query":"lightweight lenses","refs":[0,1]}}';
  reminder jsonb := jsonb_build_object('title','Pack lights','detail','Pack a torch','kind','remind',
    'due',ratchet_private.agenda_ms(now()+interval '3 days'),'refs','[0]'::jsonb);
  key jsonb; job jsonb; profile jsonb; task jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM pg_temp.settings(ns,ticket,true);
  PERFORM pg_temp.message(ns,ticket,'walk','Lightweight camera kit and lights for hiking');
  PERFORM pg_temp.message(ns,ticket,'kit','Compare lenses please');
  key := pg_temp.token(pg_temp.think(ns));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  PERFORM pg_temp.message(ns,ticket,'kit','Cancel this task.');
  ASSERT pg_temp.worker(ns,'finish',key||plan)='skipped';
  ASSERT pg_temp.api(ns,ticket,'agenda')->'entries'='[]'::jsonb;
  ASSERT pg_temp.api(ns,ticket,'auth')->'items'='[]'::jsonb;
  PERFORM pg_temp.message(ns,ticket,'kit','Compare my two new lenses');
  job := pg_temp.think(ns);
  ASSERT jsonb_array_length(job->'sources')=2 AND job#>>'{sources,1,text}'='Compare my two new lenses';
  key := pg_temp.token(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||jsonb_build_object('tasks',jsonb_build_array(
    plan#>'{tasks,0}',reminder)))='saved';
  job := pg_temp.worker(ns,'claim','{"key":"sample"}')::jsonb;
  key := pg_temp.token(job);
  ASSERT job->>'kind'='prepare' AND pg_temp.worker(ns,'check',key)='allowed';
  PERFORM pg_temp.message(ns,ticket,'other','Stop.');
  PERFORM pg_temp.message(ns,ticket,'kit','Не нужно больше!');
  ASSERT pg_temp.worker(ns,'finish',key||'{"answer":"late"}')='skipped';
  profile := pg_temp.api(ns,ticket,'agenda');
  ASSERT profile @> '{"entries":[{"kind":"prepare","status":"paused"},{"kind":"remind","status":"queued"}]}';
  ASSERT pg_temp.worker(ns,'claim','{"key":"sample"}')='{}';
  PERFORM pg_temp.message(ns,ticket,'walk','Please pause this task.');
  profile := pg_temp.api(ns,ticket,'agenda');
  SELECT e INTO STRICT task FROM jsonb_array_elements(profile->'entries') e WHERE e->>'kind'='remind';
  ASSERT task->>'status'='paused';
  profile := pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','resume',
    'revision',profile->'revision','id',task->'id'));
  ASSERT profile @> '{"entries":[{"kind":"prepare","status":"paused"},{"kind":"remind","status":"queued"}]}';
  ASSERT pg_temp.worker(ns,'claim','{"key":"sample"}')='{}';
  PERFORM pg_temp.message(ns,ticket,'new','The stop button is blue');
  job := pg_temp.think(ns);
  ASSERT job->'sources'='[{"chat":"new","text":"The stop button is blue"}]'::jsonb;
  ASSERT job->'titles'='["Pack lights"]'::jsonb;
  key := pg_temp.token(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  PERFORM pg_temp.api(ns,ticket,'agenda',jsonb_build_object('action','dismiss',
    'revision',profile->'revision','id',task->'id'));
  ASSERT pg_temp.worker(ns,'finish',key||'{"tasks":[]}')='skipped';
  -- The date key changes overnight. A repeated title must not be a way
  -- to auto-resume paused work, or send its title back to the planner.
  UPDATE ratchet_private.agenda_entries SET origin='compare lenses/2000-01-01'
    WHERE owner IN (SELECT id FROM ratchet_private.agenda_state WHERE installation=ns) AND paused;
  job := pg_temp.think(ns);
  ASSERT job->'titles'='[]'::jsonb;
  key := pg_temp.token(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||'{"tasks":[{"kind":"prepare","title":"COMPARE   lenses",
    "detail":"Try again","due":0,"refs":[0]}]}')='saved';
  profile := pg_temp.api(ns,ticket,'agenda');
  ASSERT jsonb_array_length(profile->'entries')=1 AND profile#>>'{entries,0,status}'='paused';
END $$;

-- Existing titles can outlive the 20-message window, but not a source
-- deletion that happens between the worker's claim and the receipt.
DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  job jsonb; key jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM pg_temp.settings(ns,ticket,false);
  PERFORM pg_temp.message(ns,ticket,'old','Buy a tripod this weekend');
  key := pg_temp.token(pg_temp.think(ns));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||'{"tasks":[{"kind":"prepare","title":"Tripod checklist",
    "detail":"Weekend shopping list","due":0,"refs":[0]}]}')='saved';
  key := pg_temp.token(pg_temp.worker(ns,'claim','{"key":"sample"}')::jsonb);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  ASSERT pg_temp.worker(ns,'finish',key||'{"answer":"Check the load capacity."}')='saved';
  FOR n IN 1..20 LOOP PERFORM pg_temp.message(ns,ticket,'later','Choice number '||n); END LOOP;
  job := pg_temp.think(ns);
  ASSERT job->'titles'='["Tripod checklist"]'::jsonb AND (job->'sources')::text NOT LIKE '%Buy a tripod%';
  key := pg_temp.token(job);
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  PERFORM public.ratchet('delete-chat',ns,'old','');
  ASSERT pg_temp.worker(ns,'finish',key||'{"tasks":[]}')='skipped';
  ASSERT pg_temp.think(ns)->'titles'='[]'::jsonb;
END $$;
-- A fresh owner turn, separate from the original watch, can only suspend work.
DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  watch text; job jsonb; key jsonb; profile jsonb; change jsonb;
  words text := 'Пока отложил покупку Camry.';
  resume jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true),(ns,'default','other','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM pg_temp.settings(ns,ticket,false);
  PERFORM pg_temp.message(ns,ticket,'shop','Хочу купить Toyota Camry до 2 млн');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Camry','toyota camry до 2 млн','Хочу купить Toyota Camry до 2 млн','shop')
    RETURNING id::text INTO watch;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','other','Camry','toyota camry','Other owner','shop'),
      (ns,'default','owner','Second car','камри в москве','Other city','shop');
  PERFORM pg_temp.message(ns,ticket,'trip',words);
  ASSERT pg_temp.dues(ns,watch) IS NOT NULL;
  PERFORM pg_temp.settings(ns,ticket,true);
  PERFORM pg_temp.message(ns,ticket,'trip',words);
  ASSERT pg_temp.dues(ns,watch) IS NOT NULL; -- Two possible matches.
  DELETE FROM ratchet_private.radar_items WHERE installation=ns AND query='камри в москве';
  profile := pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','scout','enabled',true,'zone','UTC',
    'hour',0,'instant',true,'revision',pg_temp.api(ns,ticket,'auth')->'revision'));
  job := pg_temp.dues(ns,watch);
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='allowed';
  key := pg_temp.token(pg_temp.think(ns));
  ASSERT pg_temp.worker(ns,'check',key)='allowed';
  change := jsonb_build_object('ticket',ticket,'chat','new','text',words,
    'expected','{"tenant":"default","username":"owner"}'::jsonb,'revision',pg_temp.api(ns,ticket,'agenda')->'revision');
  ASSERT pg_temp.worker(ns,'observe',change)='skipped'; -- No recorded turn.
  PERFORM pg_temp.message(ns,ticket,'new',words);
  ASSERT pg_temp.worker(ns,'finish',key||'{"tasks":[]}')='skipped';
  ASSERT pg_temp.dues(ns,watch) IS NULL;
  ASSERT public.ratchet('radar-check',ns,watch,job->>'token')->>'value'='skipped';
  ASSERT public.ratchet('radar-finish',ns,watch,jsonb_build_object('token',job->'token')::text)->>'value'='skipped';
  ASSERT public.ratchet('radar-retry',ns,watch,
    jsonb_build_object('token',job->'token','query','toyota camry')::text)->>'value'='skipped';
  ASSERT (SELECT count(*) FROM ratchet_private.radar_items WHERE installation=ns AND intent_paused)=1;
  resume := jsonb_build_object('action','resumeInterest','item',watch,'revision',profile->'revision');
  ASSERT pg_temp.api(ns,ticket,'auth',resume) ? 'error';
  profile := pg_temp.api(ns,ticket,'auth');
  ASSERT profile @> '{"items":[{"intentPaused":true,"intentReason":"postponed","intentChat":"new",
    "intentSource":"Пока отложил покупку Camry.","nextRun":0,"scout":false,"web":true}]}';
  ASSERT public.ratchet('radar-add',ns,ticket,jsonb_build_object('expected',change->'expected',
    'revision',profile->'revision','topic','Камри','query','Камри в Москве','chat','shop',
    'source','Хочу купить Камри в Москве')::text)->>'value'='skipped';
  ASSERT pg_temp.api(ns,ticket,'auth',jsonb_build_object('action','web','enabled',false,
    'revision',profile->'revision','item',watch)) @> '{"items":[{"intentPaused":true,"web":false}]}';
  resume := resume||jsonb_build_object('revision',pg_temp.api(ns,ticket,'auth')->'revision');
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"action":"resumeScout"}') ? 'error';
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"action":"web","enabled":true}') ? 'error';
  ASSERT pg_temp.api(ns,ticket,'auth',resume||'{"enabled":true}') ? 'error';
  PERFORM pg_temp.message(ns,ticket,'fresh','A separate question');
  job := pg_temp.think(ns);
  ASSERT job->'memory'='[]'::jsonb AND job::text NOT LIKE '%Camry%';
  profile := pg_temp.api(ns,ticket,'auth',resume);
  ASSERT profile @> '{"items":[{"intentPaused":false,"web":false,"scout":false}]}';
  ASSERT pg_temp.worker(ns,'observe',change)='skipped';
  ASSERT pg_temp.dues(ns,watch) @> '{"web":false}';
  PERFORM pg_temp.message(ns,ticket,'hold','Я передумал покупать Камри!');
  ASSERT pg_temp.dues(ns,watch) IS NULL;
  PERFORM public.ratchet('delete-chat',ns,'hold','');
  profile := pg_temp.api(ns,ticket,'auth')#>'{items,0}';
  ASSERT profile->'intentPaused'='true' AND NOT profile ?| ARRAY['intentChat','intentReason','intentSource'];
  ASSERT pg_temp.dues(ns,watch) IS NULL;
  resume := resume||jsonb_build_object('revision',pg_temp.api(ns,ticket,'auth')->'revision');
  ASSERT pg_temp.api(ns,ticket,'auth',resume) @> '{"items":[{"intentPaused":false,"web":false}]}';
  PERFORM pg_temp.message(ns,ticket,'fresh','I no longer want to buy a Camry.');
  PERFORM pg_temp.settings(ns,ticket,false);
  PERFORM pg_temp.settings(ns,ticket,true);
  profile := pg_temp.api(ns,ticket,'auth')#>'{items,0}';
  ASSERT profile->'intentPaused'='true' AND NOT profile ?| ARRAY['intentChat','intentReason','intentSource'];
  ASSERT pg_temp.dues(ns,watch) IS NULL;
END $$;
ROLLBACK;
