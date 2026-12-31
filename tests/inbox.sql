-- Private Hex deliveries, impressions and replies. Disposable PostgreSQL only.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.box(ns text,ticket text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('inbox',ns,ticket,
    ('{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.profile(ns text,ticket text,payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('auth',ns,ticket,
    ('{"op":"radar","action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||payload)::text)
    ->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.job(ns text,watch uuid)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT row FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) row
    WHERE row->>'id'=watch::text
$$;
CREATE FUNCTION pg_temp.deliver(ns text,watch uuid,n int)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  job jsonb := pg_temp.job(ns,watch);
  result jsonb := jsonb_build_object('token',job->'token','title','Match '||n,'reason','Relevant to the topic',
    'site','news.ycombinator.com','url','https://news.ycombinator.com/item?id='||n,'excerpt','');
BEGIN
  IF job->>'web'='true' THEN
    ASSERT public.ratchet('radar-check',ns,watch::text,job->>'token')->>'value'='allowed';
  END IF;
  IF job->>'scout'='true' THEN
    result := result||jsonb_build_object('site','cars.motors.ru','url','https://cars.motors.ru/listing/'||n,
      'alternatives',jsonb_build_array(jsonb_build_object('title','Alternative '||n,'site','cars.motors.ru',
        'url','https://cars.motors.ru/more/'||n,'excerpt','Another option')));
  END IF;
  RETURN public.ratchet('radar-finish',ns,watch::text,result::text)->>'value';
END $$;
CREATE FUNCTION pg_temp.next_day(watch uuid)
RETURNS void LANGUAGE sql AS $$
  UPDATE ratchet_private.radar_items SET scout_attempt_at=now()-interval '1 day',
    scout_checked_at=now()-interval '1 day',checked_at=now()-interval '1 day' WHERE id=watch
$$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  member text := encode(public.gen_random_bytes(32),'hex');
  team text := encode(public.gen_random_bytes(32),'hex');
  viewer text := encode(public.gen_random_bytes(32),'hex');
  member_req jsonb := '{"expected":{"tenant":"default","username":"member"}}';
  team_req jsonb := '{"expected":{"tenant":"team","username":"owner"}}';
  m jsonb; first jsonb; ask jsonb; original jsonb; job jsonb; profile jsonb; bad jsonb;
  settings jsonb; box jsonb; receipt jsonb; old jsonb; row_data jsonb;
  watch uuid; another uuid;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true),(ns,'default','member','admin','',true),
      (ns,'default','reader','viewer','',false),(ns,'team','owner','admin','',true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(member,'sha256'),ns,'default','member',now()+interval '1 hour'),
    (public.digest(team,'sha256'),ns,'team','owner',now()+interval '1 hour'),
    (public.digest(viewer,'sha256'),ns,'default','reader',now()+interval '1 hour');
  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.inbox_messages','SELECT');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.inbox(text,text,jsonb)','EXECUTE');
  ASSERT pg_temp.profile(ns,ticket,'{"op":"me"}')->>'inboxAvailable'='true';
  ASSERT pg_temp.box(ns,'')->>'error'='AUTH';
  ASSERT pg_temp.box(ns||'_other',ticket)->>'error'='AUTH';
  ASSERT pg_temp.box(ns,member)->>'error'='AUTH';
  ASSERT pg_temp.box(ns,team)->>'error'='AUTH';
  ASSERT pg_temp.box(ns,viewer,'{"expected":{"tenant":"default","username":"reader"}}')->>'error'
    ='Insufficient permissions';
  ASSERT pg_temp.box(ns,ticket,'{"op":"inbox"}') ? 'error';
  ASSERT pg_temp.box(ns,ticket,'{"action":"reply"}') ? 'error';
  box := pg_temp.box(ns,ticket);
  ASSERT box=jsonb_build_object('messages','[]'::jsonb,'revision',(box->>'revision')::uuid,'passive',false);

  UPDATE ratchet_private.accounts SET radar_scout=true,radar_zone='UTC',radar_hour=0
    WHERE installation=ns AND tenant='default' AND username='owner';
  PERFORM public.ratchet('append',ns,'sessions/one','{"role":"user","content":"Looking for a car."}');
  PERFORM public.ratchet('append',ns,'sessions/two','{"role":"user","content":"Under 20000."}');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat,first_source,first_chat)
    VALUES(ns,'default','owner','Cars','car','Under 20000.','two','Looking for a car.','one') RETURNING id INTO watch;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','member','Cars','car','Other owner.','one') RETURNING id INTO another;
  ASSERT pg_temp.deliver(ns,watch,101)='found';
  box := pg_temp.box(ns,ticket);
  m := box->'messages'->0;
  ASSERT m @> '{"topic":"Cars","query":"car","firstSource":"Looking for a car.","firstChat":"one",
    "chat":"two","source":"Under 20000.","title":"Match 101","site":"cars.motors.ru",
    "url":"https://cars.motors.ru/listing/101","excerpt":"","bundle":true,
    "alternatives":[{"title":"Alternative 101"}],"opened":false,"seen":false,"vote":0,"ignored":false}';
  ASSERT m->'replies'='[]'::jsonb AND m->>'item'=watch::text AND (m->>'created')::bigint>0;
  ASSERT pg_temp.box(ns,ticket)=box; -- Polling does not train or acknowledge a message.
  ASSERT pg_temp.box(ns,member,member_req)->'messages'='[]'::jsonb;
  ASSERT pg_temp.box(ns,team,team_req)->'messages'='[]'::jsonb;
  ASSERT pg_temp.box(ns,member,member_req||jsonb_build_object('action','expose','id',m->'id')) ? 'error';
  ASSERT pg_temp.box(ns,team,team_req||jsonb_build_object('action','vote','id',m->'id','vote',1)) ? 'error';
  ASSERT pg_temp.box(ns,ticket,jsonb_build_object('action','open','id',m->'id','url','injected')) ? 'error';
  ASSERT pg_temp.box(ns,ticket)=box;
  original := jsonb_build_object('id',m->'id');
  box := pg_temp.box(ns,ticket,original||'{"action":"expose"}');
  ASSERT box @> '{"messages":[{"seen":true,"opened":false,"ignored":false}]}';
  ASSERT (SELECT exposed_at IS NULL FROM ratchet_private.inbox_messages WHERE item=watch);
  settings := jsonb_build_object('action','passive','enabled',true,'revision',box->'revision');
  ASSERT pg_temp.box(ns,ticket,settings||'{"revision":"stale"}') ? 'error';
  ASSERT pg_temp.box(ns,ticket,settings||'{"enabled":1}') ? 'error';
  box := pg_temp.box(ns,ticket,settings);
  ASSERT box @> '{"passive":true,"messages":[{"ignored":false}]}';
  ASSERT pg_temp.box(ns,ticket,settings) ? 'error';
  PERFORM pg_temp.next_day(watch);
  ASSERT pg_temp.job(ns,watch) IS NULL; -- No retroactive learning.
  box := pg_temp.box(ns,ticket,original||'{"action":"open"}');
  ASSERT box @> '{"messages":[{"seen":true,"opened":true,"ignored":false}]}';
  ASSERT pg_temp.job(ns,watch) @> '{"passive":true,"ignored":[],"history":[]}';
  ASSERT pg_temp.deliver(ns,watch,102)='found';
  box := pg_temp.box(ns,ticket);
  ASSERT jsonb_array_length(box->'messages')=2;
  ASSERT box#>>'{messages,0,title}'='Match 102' AND box#>>'{messages,1,title}'='Match 101';
  old := jsonb_build_object('id',box#>'{messages,0,id}');
  PERFORM pg_temp.next_day(watch);
  ASSERT pg_temp.job(ns,watch) IS NULL;
  box := pg_temp.box(ns,ticket,old||'{"action":"expose"}');
  ASSERT box->'messages'->0 @> '{"seen":true,"ignored":false}';
  ASSERT pg_temp.profile(ns,ticket)->'items'->0 @> '{"seen":false}';
  UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '23 hours' WHERE id::text=old->>'id';
  ASSERT pg_temp.job(ns,watch) IS NULL;
  UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '25 hours' WHERE id::text=old->>'id';
  box := pg_temp.box(ns,ticket,old||'{"action":"expose"}');
  ASSERT box->'messages'->0 @> '{"ignored":true}'; -- Repeated exposure cannot move the clock.
  job := pg_temp.job(ns,watch);
  ASSERT job->'ignored'->0 @> '{"query":"car","site":"cars.motors.ru","title":"Match 102",
    "opened":false,"responded":false}';
  ASSERT (job#>>'{ignored,0,age}')::int>=86400 AND job->'history'='[]'::jsonb;
  ASSERT NOT job->'ignored'->0 ?| ARRAY['url','source','chat','item','input','answer'];
  ASSERT pg_temp.job(ns,another)->'ignored'='[]'::jsonb;
  ASSERT pg_temp.deliver(ns,watch,103)='found';
  box := pg_temp.box(ns,ticket,old||'{"action":"open"}');
  ASSERT box->'messages'->1 @> '{"ignored":false,"opened":true}';
  ASSERT box->'messages'->0 @> '{"seen":false,"title":"Match 103"}';
  ASSERT pg_temp.profile(ns,ticket)->'items'->0 @> '{"seen":false,"title":"Match 103"}';

  -- An archived rating must train on the delivery snapshot, never on a
  -- client-supplied label. It cannot consume the newest match.
  FOR bad IN SELECT * FROM jsonb_array_elements('[{"vote":0},{"vote":"1"},{"vote":true},
    {"vote":null},{"vote":2},{"vote":1,"title":"forged"}]')
  LOOP
    ASSERT pg_temp.box(ns,ticket,old||'{"action":"vote"}'||bad) ? 'error';
  END LOOP;
  box := pg_temp.box(ns,ticket,old||'{"action":"vote","vote":-1}');
  ASSERT box->'messages'->1 @> '{"vote":-1,"seen":true,"ignored":false}';
  ASSERT pg_temp.box(ns,ticket,old||'{"action":"vote","vote":1}') ? 'error';
  ASSERT pg_temp.profile(ns,ticket)->'items'->0 @> '{"title":"Match 103","rated":1,"lastVote":-1,"seen":false}';
  ASSERT pg_temp.box(ns,ticket,old||'{"action":"open"}')=box;
  first := box->'messages'->0;

  -- Replay-safe private replies. The browser never supplies a replacement
  -- title, training data or owner, and nonce internals stay out of responses.
  ask := jsonb_build_object('action','reply','id',first->'id','revision',box->'revision',
    'input','Only hybrids, please.','answer',E'Understood.\nI will look for hybrids.',
    'nonce',gen_random_uuid(),'vote',1,'query','Hybrid   car');
  FOR bad IN SELECT * FROM jsonb_array_elements('[{"nonce":null},{"nonce":"bad"},{"answer":1},{"input":""},
    {"revision":"stale"},{"vote":2},{"vote":"1"},{"query":"car"},{"query":null},{"extra":true}]')
  LOOP
    ASSERT pg_temp.box(ns,ticket,ask||bad) ? 'error',bad::text;
  END LOOP;
  ASSERT pg_temp.box(ns,ticket,ask-'input') ? 'error';
  ASSERT pg_temp.box(ns,ticket,ask-'answer') ? 'error';
  ASSERT pg_temp.box(ns,ticket,ask||jsonb_build_object('input',repeat('x',501))) ? 'error';
  ASSERT pg_temp.box(ns,ticket,ask||jsonb_build_object('answer',repeat('x',2001))) ? 'error';
  ASSERT pg_temp.box(ns,ticket,ask||old) ? 'error';
  ASSERT pg_temp.box(ns,ticket)=box;
  -- Neither a fresh inbox snapshot nor a reply to an old delivery can
  -- rewrite a paused watch. Reject the entire combined vote and reply.
  UPDATE ratchet_private.radar_items SET intent_paused=true WHERE id=watch;
  ASSERT pg_temp.box(ns,ticket,ask) ? 'error';
  ASSERT pg_temp.box(ns,ticket)=box;
  ASSERT EXISTS(SELECT FROM ratchet_private.radar_items WHERE id=watch AND query='car' AND intent_paused);
  UPDATE ratchet_private.radar_items SET intent_paused=false WHERE id=watch;
  receipt := pg_temp.box(ns,ticket,ask);
  ASSERT receipt->'messages'->0 @> '{"seen":true,"vote":1,"title":"Match 103","query":"car",
    "replies":[{"input":"Only hybrids, please."}]}';
  ASSERT (receipt#>>'{messages,0,replies,0,created}')::bigint>0;
  ASSERT NOT receipt#>'{messages,0,replies,0}' ?| ARRAY['nonce','query','vote'];
  ASSERT pg_temp.box(ns,ticket,ask)=receipt;
  ASSERT pg_temp.box(ns,ticket,ask||'{"input":"Changed"}') ? 'error';
  ASSERT pg_temp.box(ns,ticket,ask||old) ? 'error';
  profile := pg_temp.profile(ns,ticket);
  ASSERT profile->'items'->0 @> '{"query":"hybrid car","rated":2,"lastVote":1,"status":"watching"}';
  job := pg_temp.job(ns,watch);
  ASSERT job->'history'->0 @> '{"query":"car","title":"Match 103","vote":1}';
  ASSERT job->'history'->1 @> '{"query":"car","title":"Match 102","vote":-1}';
  ASSERT job->'ignored'='[]'::jsonb AND job->>'query'='hybrid car';
  ASSERT position('Only hybrids' IN job::text)=0;
  ASSERT pg_temp.deliver(ns,watch,104)='found';
  box := pg_temp.box(ns,ticket);
  row_data := box->'messages'->0;
  ASSERT row_data @> '{"title":"Match 104","query":"hybrid car","vote":0,"seen":false}';
  ASSERT pg_temp.box(ns,ticket,(ask-'vote')||jsonb_build_object(
    'revision',box->'revision','nonce',gen_random_uuid())) ? 'error'; -- Historical result.
  ask := (ask-ARRAY['query','vote'])||jsonb_build_object('revision',box->'revision',
    'nonce',gen_random_uuid(),'input','Why this one?','answer','It matched your search.');
  box := pg_temp.box(ns,ticket,ask);
  ASSERT jsonb_array_length(box#>'{messages,1,replies}')=2;
  ASSERT box->'messages'->0=row_data;
  ASSERT (SELECT count(*) FROM ratchet_private.events WHERE space=ns)=2;
  ASSERT (SELECT count(*) FROM ratchet_private.objects WHERE space=ns)=2;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.audit WHERE installation=ns);
  ASSERT pg_temp.box(ns,member,member_req)->'messages'='[]'::jsonb;

  -- Explicit feedback in Radar also updates the private chat.
  profile := pg_temp.profile(ns,ticket);
  profile := pg_temp.profile(ns,ticket,jsonb_build_object('action','seen','item',watch,'revision',profile->'revision'));
  ASSERT pg_temp.box(ns,ticket)->'messages'->0 @> '{"seen":true,"opened":false,"ignored":false}';
  profile := pg_temp.profile(ns,ticket,jsonb_build_object('action','vote','item',watch,
    'revision',profile->'revision','url',row_data->'url','useful',false));
  ASSERT pg_temp.box(ns,ticket)->'messages'->0 @> '{"vote":-1,"seen":true,"title":"Match 104"}';
  PERFORM public.ratchet('delete-chat',ns,'one','');
  ASSERT pg_temp.box(ns,ticket)->'messages'='[]'::jsonb; -- Either chat owns the lifetime.
  ASSERT pg_temp.box(ns,ticket,ask) ? 'error';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.inbox_messages WHERE item=watch);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes WHERE item=watch);
  UPDATE ratchet_private.sessions SET expires=now()-interval '1 second' WHERE installation=ns;
  ASSERT pg_temp.box(ns,ticket)->>'error'='AUTH';
END $$;

-- Roll back both the watch and message if delivery fails. The original
-- receipt must still be usable after the transaction aborts.
CREATE FUNCTION pg_temp.block_inbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'inbox unavailable' USING ERRCODE='P0011';
END $$;
CREATE TRIGGER block_inbox BEFORE INSERT ON ratchet_private.inbox_messages
  FOR EACH ROW EXECUTE FUNCTION pg_temp.block_inbox();
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  member text := encode(public.gen_random_bytes(32),'hex');
  other jsonb := '{"expected":{"tenant":"default","username":"member"}}';
  watch uuid; second_watch uuid;
  job jsonb; first jsonb; second jsonb; box jsonb; ask jsonb; profile jsonb; row_data jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','admin','',true),(ns,'default','member','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(member,'sha256'),ns,'default','member',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/sample','{"role":"user","content":"Looking for a car."}');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Cars','car','Cars','sample') RETURNING id INTO watch;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat,web,fixed_query)
    VALUES(ns,'default','member','News','news','News','sample',true,true) RETURNING id INTO second_watch;
  job := pg_temp.job(ns,watch);
  BEGIN
    PERFORM pg_temp.deliver(ns,watch,1001);
    ASSERT false,'A partial delivery committed';
  EXCEPTION WHEN SQLSTATE 'P0011' THEN NULL;
  END;
  ASSERT pg_temp.job(ns,watch)=job;
  ASSERT pg_temp.box(ns,ticket)->'messages'='[]'::jsonb;
  DROP TRIGGER block_inbox ON ratchet_private.inbox_messages;
  ASSERT pg_temp.deliver(ns,watch,1001)='found';
  ASSERT pg_temp.deliver(ns,second_watch,1001)='found';
  box := pg_temp.box(ns,ticket);
  first := box->'messages'->0;
  row_data := pg_temp.box(ns,member,other);
  second := row_data->'messages'->0;
  ASSERT first->'id'<>second->'id';
  ask := jsonb_build_object('action','reply','input','Thanks.','answer','Happy to help.',
    'nonce',gen_random_uuid(),'revision',box->'revision','id',first->'id');
  box := pg_temp.box(ns,ticket,ask);
  ASSERT box#>>'{messages,0,replies,0,input}'='Thanks.';
  ask := ask||other||jsonb_build_object('id',second->'id','revision',row_data->'revision');
  ASSERT pg_temp.box(ns,member,ask||'{"query":"different news"}') ? 'error'; -- Fixed grant.
  row_data := pg_temp.box(ns,member,ask||'{"input":"Other account."}');
  ASSERT row_data#>>'{messages,0,replies,0,input}'='Other account.'; -- Nonces are owner-scoped.
  ASSERT pg_temp.box(ns,ticket)=box;
  ask := (ask-'expected')||jsonb_build_object('id',first->'id');
  FOR n IN 2..10 LOOP
    box := pg_temp.box(ns,ticket,ask||jsonb_build_object('nonce',gen_random_uuid(),
      'revision',box->'revision','input','Reply '||n));
    ASSERT jsonb_array_length(box#>'{messages,0,replies}')=n;
  END LOOP;
  ASSERT pg_temp.box(ns,ticket,ask||jsonb_build_object(
    'nonce',gen_random_uuid(),'revision',box->'revision')) ? 'error';
  profile := pg_temp.profile(ns,ticket);
  profile := pg_temp.profile(ns,ticket,jsonb_build_object(
    'action','dismiss','revision',profile->'revision','item',watch));
  ASSERT pg_temp.box(ns,ticket)->'messages'='[]'::jsonb;
  ASSERT pg_temp.box(ns,member,other)=row_data;
  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns AND username='member';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.inbox_messages WHERE item IN (watch,second_watch));
  ASSERT pg_temp.box(ns,member,other)->>'error'='Insufficient permissions';
END $$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  watch uuid; inactive uuid;
  job jsonb; box jsonb; profile jsonb; row_data jsonb; old uuid;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,
      radar_enabled,radar_scout,radar_zone,radar_hour,inbox_passive)
    VALUES(ns,'default','owner','admin','',true,true,'UTC',0,true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/sample','{"role":"user","content":"Looking for a car."}');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Cars','car','Cars','sample') RETURNING id INTO watch;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','News','news','News','sample') RETURNING id INTO inactive;
  ASSERT pg_temp.deliver(ns,inactive,400)='found';
  old := (pg_temp.box(ns,ticket)#>>'{messages,0,id}')::uuid;
  -- More than fifty actual deliveries. One unread message on another
  -- watch must survive, even when every newer message is about cars.
  FOR n IN 1..52 LOOP
    ASSERT pg_temp.deliver(ns,watch,400+n)='found';
    SELECT to_jsonb(id) INTO row_data FROM ratchet_private.inbox_messages
      WHERE item=watch AND title='Match '||(400+n);
    box := pg_temp.box(ns,ticket,jsonb_build_object('action','expose','id',row_data));
    UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '25 hours'+n*interval '1 second'
      WHERE id::text=row_data#>>'{}';
    PERFORM pg_temp.next_day(watch);
  END LOOP;
  box := pg_temp.box(ns,ticket);
  ASSERT jsonb_array_length(box->'messages')=50;
  ASSERT box#>>'{messages,0,title}'='Match 452';
  ASSERT box#>>'{messages,49,id}'=old::text AND box#>>'{messages,49,seen}'='false';
  ASSERT pg_temp.job(ns,inactive) IS NULL;
  job := pg_temp.job(ns,watch);
  ASSERT jsonb_array_length(job->'ignored')=10 AND job#>>'{ignored,0,title}'='Match 452';
  ASSERT job->'exclude' ? 'https://cars.motors.ru/listing/404'; -- Older than the recent-URL window.
  ASSERT job->'history'='[]'::jsonb;
  box := pg_temp.box(ns,ticket,jsonb_build_object('action','reply','id',row_data,'input','Tell me more.',
    'answer','Here is why.','revision',box->'revision','nonce',gen_random_uuid()));
  ASSERT box->'messages'->0 @> '{"ignored":false,"vote":0,"seen":true}';
  ASSERT pg_temp.job(ns,watch)#>>'{ignored,0,title}'='Match 451';
  box := pg_temp.box(ns,ticket,jsonb_build_object('action','vote','id',box#>'{messages,1,id}','vote',1));
  ASSERT box->'messages'->1 @> '{"ignored":false,"vote":1}';
  ASSERT pg_temp.job(ns,watch)#>>'{ignored,0,title}'='Match 450';

  -- Withdrawal erases pending and elapsed exposures. A new opt-in must
  -- start empty, even if a worker retained the previous job.
  job := pg_temp.job(ns,watch);
  box := pg_temp.box(ns,ticket,jsonb_build_object('action','passive','enabled',false,'revision',box->'revision'));
  ASSERT box->>'passive'='false' AND NOT box @> '{"messages":[{"ignored":true}]}';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.inbox_messages WHERE item=watch AND exposed_at IS NOT NULL);
  ASSERT public.ratchet('radar-check',ns,watch::text,job->>'token')->>'value'='skipped';
  box := pg_temp.box(ns,ticket,jsonb_build_object('action','passive','enabled',true,'revision',box->'revision'));
  ASSERT pg_temp.job(ns,watch)->'ignored'='[]'::jsonb;
  profile := pg_temp.profile(ns,ticket);
  profile := pg_temp.profile(ns,ticket,jsonb_build_object('action','reset','revision',profile->'revision'));
  box := pg_temp.box(ns,ticket);
  ASSERT box->>'passive'='false' AND box->'messages'='[]'::jsonb;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.inbox_messages WHERE item IN (watch,inactive));
  ASSERT pg_temp.box(ns,ticket,jsonb_build_object(
    'action','passive','enabled',true,'revision',box->'revision')) ? 'error';
END $$;
-- A skipped headline must not block a watch outside the daily digest.
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  watch uuid;
  first jsonb; job jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled,inbox_passive)
    VALUES(ns,'default','owner','operator','',true,true);
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/chat','{"role":"user","content":"I like cameras."}');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,source,chat)
    VALUES(ns,'default','owner','Cameras','cameras','I like cameras.','chat') RETURNING id INTO watch;
  ASSERT pg_temp.deliver(ns,watch,811)='found';
  first := pg_temp.box(ns,ticket)->'messages'->0;
  PERFORM pg_temp.box(ns,ticket,jsonb_build_object('action','expose','id',first->'id'));
  PERFORM pg_temp.next_day(watch);
  ASSERT pg_temp.job(ns,watch) IS NULL;
  UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '25 hours' WHERE item=watch;
  job := pg_temp.job(ns,watch);
  ASSERT job->'exclude' ? (first->>'url') AND job->'ignored'->0->>'title'='Match 811';
  ASSERT pg_temp.deliver(ns,watch,812)='found';
  ASSERT jsonb_array_length(pg_temp.box(ns,ticket)->'messages')=2;
  ASSERT pg_temp.box(ns,ticket,jsonb_build_object('action','vote','id',first->'id','vote',1))
    @> '{"messages":[{"title":"Match 811","ignored":false,"vote":1}]}';
  ASSERT pg_temp.profile(ns,ticket)->'items'->0 @> '{"title":"Match 812","seen":false}';
END $$;
ROLLBACK;
