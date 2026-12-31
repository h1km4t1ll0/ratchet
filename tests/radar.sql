-- Only for disposable clusters. Exercise the same RPCs as the engine.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.radar(ns text, ticket text, data jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('auth',ns,ticket,data::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.add_radar(ns text, ticket text, data jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-add',ns,ticket,data::text)->>'value'
$$;
CREATE FUNCTION pg_temp.hint_radar(ns text, ticket text, data jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-hint',ns,ticket,data::text)->>'value'
$$;
CREATE FUNCTION pg_temp.finish_radar(ns text, item text, data jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-finish',ns,item,(
    jsonb_build_object('token',(SELECT token FROM ratchet_private.radar_items WHERE id::text=item)) ||
    CASE WHEN data='{}'::jsonb THEN data ELSE '{"site":"news.ycombinator.com","excerpt":""}'::jsonb||data END
  )::text)->>'value'
$$;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  owner_key text := encode(public.gen_random_bytes(32),'hex');
  person_key text := encode(public.gen_random_bytes(32),'hex');
  team_key text := encode(public.gen_random_bytes(32),'hex');
  viewer_key text := encode(public.gen_random_bytes(32),'hex');
  req jsonb := '{"op":"radar","action":"read","expected":{"tenant":"default","username":"person"}}';
  admin_req jsonb := req||'{"expected":{"tenant":"default","username":"owner"}}';
  team_req jsonb := req||'{"expected":{"tenant":"team","username":"person"}}';
  viewer_req jsonb := req||'{"expected":{"tenant":"default","username":"reader"}}';
  add_req jsonb := '{"topic":"Rust","query":"Rust","source":"I am looking for Rust jobs.","chat":"sample"}';
  article jsonb := '{"title":"Ask HN jobs","url":"https://news.ycombinator.com/item?id=101","reason":"Matches Rust"}';
  add_team jsonb;
  profile jsonb; admin jsonb; team jsonb; enable jsonb; dismiss jsonb; reset jsonb;
  invalid jsonb; item jsonb; due jsonb; first_id text; team_id text; next_id text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin',''),(ns,'default','person','operator',''),
          (ns,'default','reader','viewer',''),(ns,'team','person','admin','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(owner_key,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(person_key,'sha256'),ns,'default','person',now()+interval '1 hour'),
    (public.digest(team_key,'sha256'),ns,'team','person',now()+interval '1 hour'),
    (public.digest(viewer_key,'sha256'),ns,'default','reader',now()+interval '1 hour');
  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.radar_items','SELECT');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.radar_worker(text,text,text,text)','EXECUTE');
  ASSERT pg_temp.radar(ns,'',req)->>'authenticated'='false';
  ASSERT pg_temp.radar(ns||'_other',person_key,req)->>'authenticated'='false';
  ASSERT pg_temp.radar(ns,person_key,admin_req)->>'error'='AUTH';
  ASSERT pg_temp.radar(ns,team_key,req)->>'error'='AUTH';
  ASSERT pg_temp.radar(ns,person_key,req-'expected')->>'error'='AUTH';
  ASSERT pg_temp.radar(ns,viewer_key,viewer_req)->>'error'='Insufficient permissions';

  -- Personal prompt feedback and background monitoring are separate opt-ins.
  admin := pg_temp.radar(ns,owner_key,admin_req);
  profile := pg_temp.radar(ns,person_key,req);
  team := pg_temp.radar(ns,team_key,team_req);
  ASSERT profile=jsonb_build_object('enabled',false,'scout',false,'instant',false,'hour',19,'zone','','nextRun',0,
    'revision',(profile->>'revision')::uuid,'items','[]'::jsonb);
  ASSERT pg_temp.radar(ns,person_key,'{"op":"me"}')->>'radarEnabled'='false';
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object(
    'expected',req->'expected','revision',profile->'revision'))='skipped';
  enable := req||jsonb_build_object('action','enable','revision',profile->'revision');
  ASSERT pg_temp.radar(ns,person_key,enable||'{"items":[]}') ? 'error';
  ASSERT pg_temp.radar(ns,person_key,enable||'{"tenant":"team"}') ? 'error';
  ASSERT pg_temp.radar(ns,person_key,enable-'revision') ? 'error';
  profile := pg_temp.radar(ns,person_key,enable);
  ASSERT profile->>'enabled'='true' AND profile->'items'='[]'::jsonb;
  ASSERT pg_temp.radar(ns,person_key,enable) ? 'error';
  ASSERT pg_temp.radar(ns,person_key,'{"op":"me"}')->>'radarEnabled'='true';
  ASSERT pg_temp.radar(ns,person_key,req||'{"op":"personal"}')->>'enabled'='false';
  ASSERT pg_temp.radar(ns,person_key,req||jsonb_build_object(
    'action','add','revision',profile->'revision')||add_req) ? 'error';

  add_req := add_req||jsonb_build_object('expected',req->'expected','revision',profile->'revision');
  ASSERT pg_temp.add_radar(ns,person_key,add_req)='skipped'; -- No source chat yet.
  PERFORM public.ratchet('append',ns,'sessions/sample',
    '{"role":"user","time":1,"content":"I am looking for Rust jobs."}'||chr(10));
  ASSERT pg_temp.add_radar(ns,owner_key,add_req)='skipped';
  ASSERT pg_temp.add_radar(ns,team_key,add_req)='skipped';
  ASSERT pg_temp.add_radar(ns||'_other',person_key,add_req)='skipped';
  FOR invalid IN SELECT value FROM jsonb_array_elements('[
    {"query":null},{"query":""},{"query":[]},{"query":" "},{"chat":"a/b"},{"chat":42},
    {"topic":"Rust\nJava"},{"source":{}},{"title":"test"},{"enabled":true},{"username":"other"}
  ]') LOOP
    ASSERT pg_temp.add_radar(ns,person_key,add_req||invalid)='skipped';
  END LOOP;
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object('topic',repeat('x',101)))='skipped';
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object('source',repeat('Я',281)))='skipped';
  ASSERT pg_temp.add_radar(ns,person_key,add_req)='added';
  ASSERT pg_temp.add_radar(ns,person_key,add_req)='skipped';
  profile := pg_temp.radar(ns,person_key,req);
  item := profile->'items'->0;
  first_id := item->>'id';
  ASSERT item=jsonb_build_object('id',first_id::uuid,'topic','Rust','query','rust','source',add_req->'source',
    'chat','sample','created',(item->>'created')::bigint,'checked',0,'status','watching',
    'scout',false,'intentPaused',false,'bundle',false,'nextRun',0,'alternatives','[]'::jsonb,
    'title','','url','','reason','','seen',true,'web',false,'site','','excerpt','','rated',0,'lastVote',0);
  ASSERT (item->>'created')::bigint BETWEEN 1000000000000 AND 9000000000000;
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object(
    'query',' rust ','revision',profile->'revision'))='skipped';
  ASSERT pg_temp.radar(ns,owner_key,admin_req)=admin;
  ASSERT pg_temp.radar(ns,team_key,team_req)=team;
  ASSERT NOT (pg_temp.radar(ns,owner_key,'{"op":"members"}')::text LIKE '%radar%');
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.audit WHERE installation=ns);
  ASSERT (SELECT count(*) FROM ratchet_private.events WHERE space=ns)=1;
  ASSERT (SELECT count(*) FROM ratchet_private.objects WHERE space=ns)=1;
  due := (public.ratchet('radar-due',ns,'','')->>'value')::jsonb;
  ASSERT due=jsonb_build_array(jsonb_build_object('id',first_id,'query','rust','created',item->'created',
    'token',(due->0->>'token')::uuid,'web',false,'scout',false,'history','[]'::jsonb,
    'ignored','[]'::jsonb,'exclude','[]'::jsonb));
  ASSERT due->0->>'token' IS NOT NULL AND NOT item ? 'token';
  ASSERT public.ratchet('radar-due',ns||'_other','','')->>'value'='[]';
  ASSERT pg_temp.finish_radar(ns||'_other',first_id,article)='skipped';
  ASSERT pg_temp.finish_radar(ns,'not-an-id',article)='skipped';
  ASSERT pg_temp.finish_radar(ns,first_id,'{}')='checked';
  ASSERT pg_temp.finish_radar(ns,first_id,article)='skipped';
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';
  ASSERT (pg_temp.radar(ns,person_key,req)->'items'->0->>'checked')::bigint>0;
  UPDATE ratchet_private.radar_items SET checked_at=now()-interval '16 minutes' WHERE id=first_id::uuid;
  ASSERT ((public.ratchet('radar-due',ns,'','')->>'value')::jsonb#-'{0,token}')=(due#-'{0,token}');
  ASSERT pg_temp.finish_radar(ns,first_id,article||jsonb_build_object('token',due->0->'token'))='skipped';
  FOR invalid IN SELECT value FROM jsonb_array_elements('[
    {"url":"http://news.ycombinator.com/item?id=2"},{"url":"https://news.ycombinator.com/item?id=1#test"},
    {"url":"https://news.ycombinator.com/item?id=1\n"},{"url":"https://example.org"},
    {"url":"https://newsxycombinator.com/item?id=12"},{"url":"javascript:alert(1)"},
    {"title":false},{"title":"\u202eabc"},{"reason":" "},{"extra":true}
  ]') LOOP
    ASSERT pg_temp.finish_radar(ns,first_id,article||invalid)='skipped';
  END LOOP;
  ASSERT pg_temp.finish_radar(ns,first_id,article-'title')='skipped';
  ASSERT pg_temp.finish_radar(ns,first_id,article)='found';
  ASSERT pg_temp.finish_radar(ns,first_id,article)='skipped';
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';
  dismiss := req||jsonb_build_object('action','dismiss','item',first_id,'revision',profile->'revision');
  ASSERT pg_temp.radar(ns,person_key,dismiss) ? 'error'; -- stale
  profile := pg_temp.radar(ns,person_key,req);
  item := profile->'items'->0;
  ASSERT item @> article AND item->>'status'='found' AND item->>'seen'='false';
  profile := pg_temp.radar(ns,person_key,req||jsonb_build_object(
    'action','seen','item',first_id,'revision',profile->'revision'));
  ASSERT profile->'items'->0->>'seen'='true';

  -- The same article cannot interrupt one account twice. A different
  -- tenant with the same username can independently receive it.
  add_req := add_req||jsonb_build_object('query','jobs','revision',profile->'revision');
  ASSERT pg_temp.add_radar(ns,person_key,add_req)='added';
  profile := pg_temp.radar(ns,person_key,req);
  next_id := profile->'items'->0->>'id';
  ASSERT pg_temp.finish_radar(ns,next_id,article)='checked';
  team := pg_temp.radar(ns,team_key,team_req||jsonb_build_object('action','enable','revision',team->'revision'));
  add_team := add_req||jsonb_build_object('expected',team_req->'expected','revision',team->'revision');
  ASSERT pg_temp.add_radar(ns,team_key,add_team)='skipped';
  PERFORM public.ratchet('append',ns||':team','sessions/sample',
    '{"role":"user","time":2,"content":"I am looking for Rust jobs."}'||chr(10));
  ASSERT pg_temp.add_radar(ns,team_key,add_team)='added';
  team := pg_temp.radar(ns,team_key,team_req);
  team_id := team->'items'->0->>'id';
  ASSERT pg_temp.finish_radar(ns,team_id,article)='found';
  team := pg_temp.radar(ns,team_key,team_req);
  ASSERT team->'items'->0->>'seen'='false';
  ASSERT pg_temp.radar(ns,person_key,dismiss||jsonb_build_object(
    'item',team_id,'revision',profile->'revision')) ? 'error';
  ASSERT pg_temp.radar(ns,team_key,team_req)=team;
  profile := pg_temp.radar(ns,person_key,dismiss||jsonb_build_object('revision',profile->'revision'));
  ASSERT jsonb_array_length(profile->'items')=1 AND profile->'items'->0->>'id'=next_id;
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object(
    'query','rust','revision',profile->'revision'))='skipped';
  PERFORM public.ratchet('delete-chat',ns,'sample','');
  ASSERT pg_temp.radar(ns,person_key,req)->'items'='[]'::jsonb;
  ASSERT pg_temp.radar(ns,team_key,team_req)=team;
  ASSERT pg_temp.finish_radar(ns,next_id,article)='skipped';
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object('revision',profile->'revision'))='skipped';
  PERFORM public.ratchet('append',ns,'sessions/sample',
    '{"role":"user","time":3,"content":"I am looking for Rust jobs."}'||chr(10));
  profile := pg_temp.radar(ns,person_key,req);
  reset := req||jsonb_build_object('action','reset','revision',profile->'revision');
  profile := pg_temp.radar(ns,person_key,reset);
  ASSERT profile->>'enabled'='false' AND profile->'items'='[]'::jsonb;
  ASSERT pg_temp.radar(ns,person_key,reset) ? 'error';
  profile := pg_temp.radar(ns,person_key,enable||jsonb_build_object('revision',profile->'revision'));
  add_req := add_req||jsonb_build_object('query','rust','revision',profile->'revision');
  ASSERT pg_temp.add_radar(ns,person_key,add_req)='added'; -- Reset also clears muted topics.
  profile := pg_temp.radar(ns,person_key,req);
  next_id := profile->'items'->0->>'id';
  profile := pg_temp.radar(ns,person_key,reset||jsonb_build_object('revision',profile->'revision'));
  ASSERT profile->>'enabled'='false' AND profile->'items'='[]'::jsonb;
  ASSERT pg_temp.finish_radar(ns,next_id,article)='skipped';
  ASSERT pg_temp.add_radar(ns,person_key,add_req)='skipped';
  ASSERT pg_temp.radar(ns,person_key,'{"op":"me"}')->>'radarEnabled'='false';

  -- Bound the queue and preserve independent progress for busy accounts.
  profile := pg_temp.radar(ns,person_key,enable||jsonb_build_object('revision',profile->'revision'));
  FOR i IN 1..20 LOOP
    ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object(
      'query','watch '||i,'revision',profile->'revision'))='added';
    profile := pg_temp.radar(ns,person_key,req);
  END LOOP;
  ASSERT pg_temp.add_radar(ns,person_key,add_req||jsonb_build_object('revision',profile->'revision'))='skipped';
  ASSERT jsonb_array_length(profile->'items')=20;
  FOR i IN 1..15 LOOP
    ASSERT pg_temp.add_radar(ns,team_key,add_team||jsonb_build_object(
      'query','watch '||i,'revision',team->'revision'))='added';
    team := pg_temp.radar(ns,team_key,team_req);
  END LOOP;
  ASSERT jsonb_array_length((public.ratchet('radar-due',ns,'','')->>'value')::jsonb)=32;
  UPDATE ratchet_private.sessions SET expires=now()-interval '1 second' WHERE hash=public.digest(team_key,'sha256');
  ASSERT pg_temp.radar(ns,team_key,team_req)->>'authenticated'='false';
  ASSERT pg_temp.add_radar(ns,team_key,add_team||jsonb_build_object(
    'query','expired','revision',team->'revision'))='skipped';
  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns AND tenant='default' AND username='person';
  ASSERT pg_temp.radar(ns,person_key,'{"op":"me"}')->>'radarEnabled'='false';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND tenant='default');
  ASSERT jsonb_array_length((public.ratchet('radar-due',ns,'','')->>'value')::jsonb)=15;
  DELETE FROM ratchet_private.accounts WHERE installation=ns AND tenant='team';
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
END $$;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  req jsonb := '{"op":"radar","action":"read","expected":{"tenant":"default","username":"owner"}}';
  first_msg text := 'How does Rust work?';
  second_msg text := 'Any Rust tutorials?';
  strong_msg text := 'I am interested in Rust.';
  first_hash text := encode(public.digest(lower(first_msg),'sha256'),'hex');
  second_hash text := encode(public.digest(lower(second_msg),'sha256'),'hex');
  hint jsonb := jsonb_build_object('expected',req->'expected','source',first_msg,'topic','Rust',
    'query','rust','chat','one','fingerprint',first_hash);
  later jsonb := jsonb_build_object('source',second_msg,'chat','two','fingerprint',second_hash);
  article jsonb := '{"title":"Rust news","url":"https://news.ycombinator.com/item?id=101","reason":"Matches Rust"}';
  profile jsonb; first jsonb; item jsonb; promote jsonb; due jsonb; bad jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin','');
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/one',jsonb_build_object('role','user','content',first_msg)::text||chr(10));
  PERFORM public.ratchet('append',ns,'sessions/two',jsonb_build_object('role','user','content',second_msg)::text||chr(10));
  profile := pg_temp.radar(ns,ticket,req);
  ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('revision',profile->'revision'))='skipped';
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object('action','enable','revision',profile->'revision'));
  hint := hint||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.hint_radar(ns,ticket,hint-'fingerprint')='skipped';
  ASSERT pg_temp.add_radar(ns,ticket,hint)='skipped';
  FOR bad IN SELECT value FROM jsonb_array_elements(jsonb_build_array(
    null,false,'',repeat('A',64),repeat('1',63),repeat('1',65),repeat('x',64)
  )) LOOP
    ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('fingerprint',bad))='skipped';
  END LOOP;
  ASSERT pg_temp.hint_radar(ns,ticket,hint)='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  first := profile->'items'->0;
  ASSERT first->>'status'='noticed' AND first->>'seen'='true' AND first->>'checked'='0';
  ASSERT first->>'chat'='one' AND first->>'source'=first_msg AND NOT first ? 'firstSource';
  ASSERT NOT first ? 'fingerprint' AND position(first_hash in profile::text)=0;
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';
  ASSERT pg_temp.finish_radar(ns,first->>'id',article)='skipped';
  ASSERT pg_temp.radar(ns,ticket,req||jsonb_build_object(
    'action','seen','item',first->'id','revision',profile->'revision')) ? 'error';
  ASSERT pg_temp.hint_radar(ns,ticket,hint||later)='skipped'; -- stale
  hint := hint||jsonb_build_object('revision',profile->'revision');
  ASSERT pg_temp.hint_radar(ns,ticket,hint||'{"chat":"two"}')='skipped';
  ASSERT pg_temp.radar(ns,ticket,req)=profile;
  ASSERT pg_temp.hint_radar(ns,ticket,hint||later)='added';
  profile := pg_temp.radar(ns,ticket,req);
  item := profile->'items'->0;
  ASSERT jsonb_array_length(profile->'items')=1 AND item->'id'=first->'id' AND item->>'status'='watching';
  ASSERT item->>'firstSource'=first_msg AND item->>'firstChat'='one' AND item->'firstCreated'=first->'created';
  ASSERT item->>'source'=second_msg AND item->>'chat'='two' AND NOT item ? 'fingerprint';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns AND fingerprint IS NOT NULL);
  due := (public.ratchet('radar-due',ns,'','')->>'value')::jsonb;
  ASSERT due=jsonb_build_array(jsonb_build_object('id',item->'id','query','rust','created',item->'created',
    'token',(due->0->>'token')::uuid,'web',false,'scout',false,'history','[]'::jsonb,
    'ignored','[]'::jsonb,'exclude','[]'::jsonb));
  ASSERT pg_temp.finish_radar(ns,item->>'id',article)='found';
  PERFORM public.ratchet('delete-chat',ns,'one','');
  profile := pg_temp.radar(ns,ticket,req);
  ASSERT profile->'items'='[]'::jsonb; -- the original source owns a cascade too

  PERFORM public.ratchet('append',ns,'sessions/one',jsonb_build_object('role','user','content',first_msg)::text||chr(10));
  ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('revision',profile->'revision'))='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  promote := (hint-'fingerprint')||jsonb_build_object('revision',profile->'revision','chat','two','source',strong_msg);
  ASSERT pg_temp.add_radar(ns,ticket,promote)='added';
  item := pg_temp.radar(ns,ticket,req)->'items'->0;
  ASSERT item->>'firstSource'=first_msg AND item->>'source'=strong_msg AND item->>'status'='watching';
  PERFORM public.ratchet('delete-chat',ns,'two','');
  profile := pg_temp.radar(ns,ticket,req);
  ASSERT profile->'items'='[]'::jsonb;
  ASSERT pg_temp.finish_radar(ns,item->>'id',article)='skipped';

  -- Expired hints are erased both during an idle sweep and when a new message arrives.
  ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('revision',profile->'revision'))='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  UPDATE ratchet_private.radar_items SET created_at=now()-interval '169 hours' WHERE installation=ns;
  ASSERT public.ratchet('radar-due',ns,'','')->>'value'='[]';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
  ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('revision',profile->'revision'))='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  UPDATE ratchet_private.radar_items SET created_at=now()-interval '169 hours' WHERE installation=ns;
  PERFORM public.ratchet('append',ns,'sessions/two',jsonb_build_object('role','user','content',second_msg)::text||chr(10));
  ASSERT pg_temp.hint_radar(ns,ticket,hint||later||jsonb_build_object('revision',profile->'revision'))='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  item := profile->'items'->0;
  ASSERT item->>'source'=second_msg AND item->>'status'='noticed' AND NOT item ? 'firstChat';
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object(
    'action','dismiss','item',item->'id','revision',profile->'revision'));
  ASSERT profile->'items'='[]'::jsonb;
  ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('revision',profile->'revision'))='skipped';
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object('action','reset','revision',profile->'revision'));
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object('action','enable','revision',profile->'revision'));
  ASSERT pg_temp.hint_radar(ns,ticket,hint||jsonb_build_object('revision',profile->'revision'))='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object('action','reset','revision',profile->'revision'));
  ASSERT profile->'items'='[]'::jsonb AND NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
END $$;
CREATE FUNCTION pg_temp.watch(ns text, item text)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT entry FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) entry
    WHERE entry->>'id'=item
$$;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  other text := encode(public.gen_random_bytes(32),'hex');
  req jsonb := '{"op":"radar","action":"read","expected":{"tenant":"default","username":"owner"}}';
  req2 jsonb := req||'{"expected":{"tenant":"default","username":"member"}}';
  add_req jsonb := '{"topic":"Baking","query":"Baking","source":"I am interested in baking.","chat":"sample"}';
  article jsonb := '{"title":"Baking bread","url":"https://en.wikipedia.org/?curid=123",
    "site":"en.wikipedia.org","excerpt":"Sourdough guide","reason":"Matches Baking"}';
  story jsonb := '{"title":"Baking news","url":"https://news.google.com/rss/articles/AA-b_1",
    "site":"news.google.com","excerpt":"","reason":"Baking stories"}';
  profile jsonb; member jsonb; row_data jsonb; due jsonb; bad jsonb; web_req jsonb; vote_req jsonb;
  id1 text; id2 text; pending text; token text; url text; first_token text;
BEGIN
  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.radar_votes','SELECT');
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin',''),(ns,'default','member','operator','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(other,'sha256'),ns,'default','member',now()+interval '1 hour');
  PERFORM public.ratchet('append',ns,'sessions/sample',jsonb_build_object(
    'role','user','content',add_req->'source')::text||chr(10));
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object(
    'action','enable','revision',pg_temp.radar(ns,ticket,req)->'revision'));
  member := pg_temp.radar(ns,other,req2||jsonb_build_object(
    'action','enable','revision',pg_temp.radar(ns,other,req2)->'revision'));
  ASSERT pg_temp.add_radar(ns,ticket,add_req||jsonb_build_object(
    'revision',profile->'revision','expected',req->'expected'))='added';
  ASSERT pg_temp.add_radar(ns,other,add_req||jsonb_build_object(
    'revision',member->'revision','expected',req2->'expected'))='added';
  profile := pg_temp.radar(ns,ticket,req);
  member := pg_temp.radar(ns,other,req2);
  id1 := profile->'items'->0->>'id';
  id2 := member->'items'->0->>'id';
  first_token := pg_temp.watch(ns,id1)->>'token';
  ASSERT public.ratchet('radar-check',ns,id1,first_token)->>'value'='skipped';
  ASSERT public.ratchet('radar-finish',ns,id1,article::text)->>'value'='skipped';
  ASSERT pg_temp.finish_radar(ns,id1,article)='skipped'; -- No web consent.
  ASSERT pg_temp.hint_radar(ns,ticket,add_req||jsonb_build_object('query','bread',
    'revision',profile->'revision','expected',req->'expected','fingerprint',repeat('1',64)))='noticed';
  profile := pg_temp.radar(ns,ticket,req);
  pending := profile->'items'->0->>'id';
  web_req := req||jsonb_build_object('action','web','revision',profile->'revision','item',id1,'enabled',true);
  ASSERT pg_temp.radar(ns,ticket,web_req||jsonb_build_object('item',pending)) ? 'error';
  ASSERT pg_temp.radar(ns,ticket,web_req||jsonb_build_object('item',id2)) ? 'error';
  ASSERT pg_temp.radar(ns,ticket,web_req||'{"enabled":"true"}') ? 'error';
  ASSERT pg_temp.radar(ns,ticket,web_req||'{"query":"custom"}') ? 'error';
  profile := pg_temp.radar(ns,ticket,web_req);
  due := pg_temp.watch(ns,id1);
  token := due->>'token';
  ASSERT due->>'web'='true' AND token<>first_token AND position(token in profile::text)=0;
  ASSERT pg_temp.finish_radar(ns,id1,article)='skipped'; -- No claim yet.
  ASSERT public.ratchet('radar-check',ns,id1,token)->>'value'='allowed';
  ASSERT public.ratchet('radar-check',ns,id1,token)->>'value'='skipped'; -- A competing worker.
  ASSERT pg_temp.watch(ns,id1) IS NULL;
  ASSERT public.ratchet('radar-check',ns,id2,token)->>'value'='skipped';
  ASSERT public.ratchet('radar-check',ns||'_other',id1,token)->>'value'='skipped';
  ASSERT pg_temp.radar(ns,ticket,web_req) ? 'error';
  profile := pg_temp.radar(ns,ticket,web_req||jsonb_build_object('revision',profile->'revision','enabled',false));
  ASSERT public.ratchet('radar-check',ns,id1,token)->>'value'='skipped';
  profile := pg_temp.radar(ns,ticket,web_req||jsonb_build_object('revision',profile->'revision'));
  first_token := pg_temp.watch(ns,id1)->>'token';
  ASSERT public.ratchet('radar-check',ns,id1,first_token)->>'value'='allowed';
  ASSERT pg_temp.finish_radar(ns,id1,article||jsonb_build_object('token',token))='skipped';
  UPDATE ratchet_private.radar_items SET web_until=now()-interval '1 second' WHERE id=id1::uuid;
  ASSERT pg_temp.finish_radar(ns,id1,article)='skipped'; -- Reply after a lease expired.
  token := pg_temp.watch(ns,id1)->>'token';
  ASSERT token<>first_token AND public.ratchet('radar-check',ns,id1,token)->>'value'='allowed';
  ASSERT pg_temp.finish_radar(ns,id1,article||jsonb_build_object('token',first_token))='skipped';
  FOR bad IN SELECT value FROM jsonb_array_elements('[
    {"url":"http://en.wikipedia.org/?curid=123"},{"url":"https://en.wikipedia.org/?curid=0"},
    {"url":"https://en.wikipedia.org/?curid=1#test"},{"url":"https://en.wikipedia.org/?curid=1&x=2"},
    {"url":"https://en.wikipedia.org:443/?curid=1"},{"url":"https://en.wikipedia.org@attacker.org/?curid=1"},
    {"site":"news.google.com"},{"site":null},{"excerpt":null},{"excerpt":[]},{"excerpt":"\u202e"},
    {"site":"news.google.com","url":"https://news.google.com/rss/articles/a?redirect=evil"},
    {"site":"news.google.com","url":"https://news.google.com/rss/articles/../redirect"}
  ]') LOOP
    ASSERT pg_temp.finish_radar(ns,id1,article||bad)='skipped';
  END LOOP;
  ASSERT pg_temp.finish_radar(ns,id1,article||jsonb_build_object('excerpt',repeat('x',321)))='skipped';
  ASSERT pg_temp.finish_radar(ns,id1,article||jsonb_build_object(
    'url','https://en.wikipedia.org/?curid='||repeat('1',1024)))='skipped';
  ASSERT public.ratchet('radar-finish',ns,id1,(article||jsonb_build_object('token',token))::text)->>'value'='found';
  ASSERT public.ratchet('radar-check',ns,id1,token)->>'value'='skipped';
  profile := pg_temp.radar(ns,ticket,req);
  row_data := profile->'items'->0;
  ASSERT row_data @> article AND row_data->>'web'='true';
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object('action','seen','item',id1,'revision',profile->'revision'));
  ASSERT pg_temp.watch(ns,id1) IS NULL; -- Reading is not a vote and cannot trigger another search.
  profile := pg_temp.radar(ns,ticket,web_req||jsonb_build_object('revision',profile->'revision','enabled',false));
  ASSERT pg_temp.watch(ns,id1) IS NULL;
  vote_req := req||jsonb_build_object('action','vote','revision',profile->'revision',
      'item',id1,'url',article->'url','useful',true);
  ASSERT pg_temp.radar(ns,ticket,vote_req||'{"useful":1}') ? 'error';
  ASSERT pg_temp.radar(ns,ticket,vote_req||'{"title":"invented"}') ? 'error';
  ASSERT pg_temp.radar(ns,ticket,vote_req||'{"url":"another"}') ? 'error';
  ASSERT pg_temp.radar(ns,other,vote_req||jsonb_build_object(
      'expected',req2->'expected','revision',member->'revision')) ? 'error';
  profile := pg_temp.radar(ns,ticket,vote_req);
  row_data := profile->'items'->1;
  ASSERT row_data @> '{"web":false,"rated":1,"lastVote":1,"status":"watching","title":"","url":"","excerpt":""}';
  ASSERT position('Baking bread' in profile::text)=0;
  ASSERT pg_temp.radar(ns,ticket,vote_req) ? 'error';
  ASSERT pg_temp.radar(ns,ticket,vote_req||jsonb_build_object('revision',profile->'revision')) ? 'error';
  due := pg_temp.watch(ns,id1);
  ASSERT (due->'history'#-'{0,age}')=jsonb_build_array((article-ARRAY['excerpt','reason'])||'{"query":"baking","vote":1}');
  ASSERT (due#>>'{history,0,age}')::int BETWEEN 0 AND 60;
  UPDATE ratchet_private.radar_votes SET voted_at=now()-interval '16 days' WHERE item=id1::uuid;
  ASSERT (pg_temp.watch(ns,id1)#>>'{history,0,age}')::int>=1382400;
  UPDATE ratchet_private.radar_votes SET voted_at=NULL WHERE item=id1::uuid;
  ASSERT NOT (pg_temp.watch(ns,id1)#>'{history,0}') ? 'age';
  ASSERT due->'exclude'=jsonb_build_array(article->'url') AND due->>'web'='false';
  ASSERT pg_temp.watch(ns,id2) @> '{"history":[],"exclude":[],"web":false}';
  ASSERT pg_temp.watch(ns,id2)->'history'='[]'::jsonb AND pg_temp.watch(ns,id2)->'exclude'='[]'::jsonb;
  ASSERT pg_temp.finish_radar(ns,id1,story)='skipped';
  profile := pg_temp.radar(ns,ticket,web_req||jsonb_build_object('revision',profile->'revision'));
  ASSERT public.ratchet('radar-check',ns,id1,pg_temp.watch(ns,id1)->>'token')->>'value'='allowed';
  ASSERT pg_temp.finish_radar(ns,id1,article)='checked'; -- Already rated.
  ASSERT pg_temp.watch(ns,id1) IS NULL;
  UPDATE ratchet_private.radar_items SET checked_at=now()-interval '16 minutes' WHERE id=id1::uuid;
  ASSERT public.ratchet('radar-check',ns,id1,pg_temp.watch(ns,id1)->>'token')->>'value'='allowed';
  ASSERT pg_temp.finish_radar(ns,id1,story)='found';
  profile := pg_temp.radar(ns,ticket,req);
  profile := pg_temp.radar(ns,ticket,vote_req||jsonb_build_object(
      'revision',profile->'revision','url',story->'url','useful',false));
  ASSERT profile->'items'->1 @> '{"rated":2,"lastVote":-1,"web":true}';
  ASSERT pg_temp.watch(ns,id1)->'history'->0 @> '{"vote":-1,"title":"Baking news"}';
  FOR i IN 1..31 LOOP
    url := 'https://ru.wikipedia.org/?curid='||i;
    ASSERT public.ratchet('radar-check',ns,id1,pg_temp.watch(ns,id1)->>'token')->>'value'='allowed';
    ASSERT pg_temp.finish_radar(ns,id1,article||jsonb_build_object('site','ru.wikipedia.org','url',url))='found';
    profile := pg_temp.radar(ns,ticket,req);
    profile := pg_temp.radar(ns,ticket,vote_req||jsonb_build_object('url',url,'revision',profile->'revision'));
  END LOOP;
  due := pg_temp.watch(ns,id1);
  ASSERT jsonb_array_length(due->'history')=30 AND jsonb_array_length(due->'exclude')=30;
  ASSERT due->'history'->0->>'url'=url AND profile->'items'->1->>'rated'='30';
  ASSERT public.ratchet('radar-check',ns,id1,due->>'token')->>'value'='allowed';
  ASSERT pg_temp.finish_radar(ns,id1,article)='checked'; -- Outside training horizon, still blocked.
  -- The same account can learn across topics. Web consent is topic-local.
  ASSERT pg_temp.add_radar(ns,ticket,add_req||jsonb_build_object('query','bread',
      'expected',req->'expected','revision',profile->'revision'))='added';
  ASSERT (SELECT jsonb_agg(v-'age') FROM jsonb_array_elements(pg_temp.watch(ns,pending)->'history') v)
      =(SELECT jsonb_agg(v-'age') FROM jsonb_array_elements(due->'history') v);
  ASSERT pg_temp.watch(ns,pending)->>'web'='false';
  url := 'https://news.ycombinator.com/item?id=501';
  ASSERT pg_temp.finish_radar(ns,pending,jsonb_build_object(
      'title','Sourdough recipe','url',url,'reason','Bread'))='found';
  UPDATE ratchet_private.radar_items SET checked_at=now()-interval '16 minutes' WHERE id=id1::uuid;
  ASSERT pg_temp.watch(ns,id1)->'exclude' ? url;
  profile := pg_temp.radar(ns,ticket,req);
  profile := pg_temp.radar(ns,ticket,vote_req||jsonb_build_object(
      'item',pending,'url',url,'revision',profile->'revision'));
  due := pg_temp.watch(ns,id1);
  ASSERT jsonb_array_length(due->'history')=30 AND due->'history'->0->>'query'='bread';
  profile := pg_temp.radar(ns,ticket,req||jsonb_build_object(
      'action','dismiss','item',pending,'revision',profile->'revision'));
  ASSERT profile->'items'->0->>'rated'='29';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes WHERE item=pending::uuid);
  ASSERT NOT pg_temp.watch(ns,id1)->'exclude' ? url;
  ASSERT pg_temp.radar(ns,other,req2)=member;
  ASSERT (SELECT count(*) FROM ratchet_private.objects WHERE space=ns)=1;
  ASSERT (SELECT count(*) FROM ratchet_private.events WHERE space=ns)=1;
  PERFORM public.ratchet('delete-chat',ns,'sample','');
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes WHERE item=id1::uuid);
  ASSERT pg_temp.radar(ns,ticket,req)->'items'='[]'::jsonb;
END $$;
ROLLBACK;
