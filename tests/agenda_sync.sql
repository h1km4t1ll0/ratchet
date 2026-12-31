-- Run after deploy/postgres/init.sql in a disposable database. All accounts,
-- provider snapshots and out-of-order network replies are synthetic.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;

CREATE FUNCTION pg_temp.sync_rpc(ns text, ticket text, payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('agenda',ns,ticket,
    ('{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||payload)::text)->>'value')::jsonb
$$;

-- Construct a packet from the receipt the caller saw before fetching data.
-- In particular, never refresh a stale packet from current database state.
CREATE FUNCTION pg_temp.packet(receipt jsonb, verb text, batch jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('action','sync-'||verb,'service',receipt->'service','source',receipt->'source')
    || CASE WHEN verb IN ('enable','apply','health')
      THEN jsonb_build_object('version',receipt->'version') ELSE '{}'::jsonb END
    || CASE WHEN verb IN ('apply','stop','remove','health')
      THEN jsonb_build_object('consent',receipt->'consent') ELSE '{}'::jsonb END
    || CASE WHEN verb='apply' THEN jsonb_build_object('events',batch) ELSE '{}'::jsonb END
$$;

CREATE FUNCTION pg_temp.report(receipt jsonb, status text DEFAULT 'retry', delay integer DEFAULT 300)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.packet(receipt,'health')||jsonb_build_object(
    'healthRevision',receipt->'healthRevision','status',status,'delay',delay)
$$;

DO $$
DECLARE
  ns text := 'test_'||replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  member text := encode(public.gen_random_bytes(32),'hex');
  colleague text := encode(public.gen_random_bytes(32),'hex');
  viewer text := encode(public.gen_random_bytes(32),'hex');
  team jsonb := '{"expected":{"tenant":"team","username":"owner"}}';
  admin jsonb := '{"expected":{"tenant":"default","username":"admin"}}';
  lookup jsonb := jsonb_build_object('action','sync-status','service','calendar','source',repeat('a',64));
  entry jsonb := jsonb_build_object('id',repeat('a',32),'title','Manual',
    'start',ratchet_private.agenda_ms(now()+interval '10 minutes'),
    'end',ratchet_private.agenda_ms(now()+interval '1 hour'));
  meeting jsonb := entry||'{"title":"Remote"}';
  second jsonb := entry||jsonb_build_object('id',repeat('b',32),'title','Second');
  batch jsonb := jsonb_build_array(meeting,second);
  profile jsonb; prior jsonb; missing jsonb; calendar jsonb; peer jsonb; peer_profile jsonb;
  bad jsonb; packet jsonb; saved jsonb; other jsonb; drive jsonb; github jsonb; stopped jsonb;
  report jsonb; reported jsonb; blocked jsonb; rejected jsonb; pending jsonb;
  field_name text; before_ms bigint; seen_ms bigint;
  meeting_id text; second_id text; account_id uuid; remote text;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','operator',''),(ns,'team','owner','admin',''),(ns,'default','reader','viewer',''),
      (ns,'default','admin','admin','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(member,'sha256'),ns,'team','owner',now()+interval '1 hour'),
    (public.digest(colleague,'sha256'),ns,'default','admin',now()+interval '1 hour'),
    (public.digest(viewer,'sha256'),ns,'default','reader',now()+interval '1 hour');

  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.agenda_sources','SELECT,INSERT,UPDATE,DELETE');
  ASSERT NOT has_function_privilege('ratchet_api',
    'ratchet_private.agenda_sync(ratchet_private.agenda_state,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('ratchet_api',
    'ratchet_private.agenda_reconcile(ratchet_private.agenda_sources,jsonb)','EXECUTE');
  ASSERT NOT has_function_privilege('ratchet_api',
    'ratchet_private.agenda_source_health(ratchet_private.agenda_sources)','EXECUTE');
  ASSERT pg_temp.sync_rpc(ns,'',lookup)->>'error'='AUTH';
  ASSERT pg_temp.sync_rpc(ns||'_other',ticket,lookup)->>'error'='AUTH';
  ASSERT pg_temp.sync_rpc(ns,member,lookup)->>'error'='AUTH';
  ASSERT pg_temp.sync_rpc(ns,viewer,lookup||'{"expected":{"tenant":"default","username":"reader"}}')->>'error'
    ='Insufficient permissions';

  -- A status read grants nothing. An unrelated agenda edit invalidates the
  -- version presented at first consent for a previously absent source.
  missing := pg_temp.sync_rpc(ns,ticket,lookup);
  profile := pg_temp.sync_rpc(ns,ticket);
  SELECT id INTO STRICT account_id FROM ratchet_private.agenda_state
    WHERE installation=ns AND tenant='default' AND username='owner';
  ASSERT missing=(lookup-'action')||jsonb_build_object('version',profile->'revision','enabled',false,
    'count',0,'checked',NULL,'consent',NULL);
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(missing,'apply',batch)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(missing,'enable')-'version') ? 'error';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"source":"abc"},{"service":"mail"},{"source":null},{"service":null},{"service":["drive"]},
    {"action":"sync-other"},{"consent":null},{"events":[]},{"ticket":"unexpected"}]')
  LOOP
    ASSERT pg_temp.sync_rpc(ns,ticket,lookup||bad) ? 'error',bad::text;
  END LOOP;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_sources WHERE owner=account_id);
  profile := pg_temp.sync_rpc(ns,ticket,jsonb_build_object('action','calendar','events',jsonb_build_array(entry),
    'revision',profile->'revision'));
  ASSERT profile @> '{"calendar":1,"entries":[{"title":"Manual"}]}';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(missing,'enable')) ? 'error';
  missing := pg_temp.sync_rpc(ns,ticket,lookup);
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(missing,'enable'));
  ASSERT calendar @> '{"enabled":true,"count":0,"checked":null}';
  ASSERT (calendar->>'consent')::uuid IS NOT NULL AND (calendar->>'version')::uuid IS NOT NULL;
  ASSERT calendar @> '{"health":null}' AND (calendar->>'healthRevision')::uuid IS NOT NULL;
  ASSERT pg_temp.sync_rpc(ns,ticket) @> '{"connections":[{"enabled":true,"health":null}]}';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(missing,'enable')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup||'{"service":"drive"}') ? 'error';

  -- Even equal account names, source hashes and item IDs in another
  -- tenant have independent grants, snapshots, revisions and row IDs.
  peer := pg_temp.sync_rpc(ns,member,team||lookup);
  ASSERT peer @> '{"enabled":false,"consent":null,"count":0}';
  peer := pg_temp.sync_rpc(ns,member,team||pg_temp.packet(peer,'enable'));
  ASSERT peer->'consent'<>calendar->'consent';
  peer := pg_temp.sync_rpc(ns,member,team||pg_temp.packet(peer,'apply',
    jsonb_build_array(meeting||'{"title":"Private peer"}')));
  peer_profile := pg_temp.sync_rpc(ns,member,team);
  ASSERT peer_profile @> '{"calendar":0,"entries":[{"title":"Private peer"}]}';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(peer,'remove')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,member,team||pg_temp.packet(calendar,'stop')) ? 'error';

  -- Worker-only reports are scoped to this source, owner, consent, scan
  -- version and report revision. Neither arbitrary diagnostics nor client
  -- timestamps may reach the inbox, even when the grant is valid.
  report := pg_temp.report(calendar);
  prior := pg_temp.sync_rpc(ns,ticket);
  ASSERT pg_temp.sync_rpc(ns,'',report)->>'error'='AUTH';
  ASSERT pg_temp.sync_rpc(ns||'_other',ticket,report)->>'error'='AUTH';
  ASSERT pg_temp.sync_rpc(ns,colleague,report)->>'error'='AUTH';
  ASSERT pg_temp.sync_rpc(ns,colleague,admin||report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,colleague,admin) @> '{"connections":[]}';
  ASSERT pg_temp.sync_rpc(ns,member,team||report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(peer)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(missing)) ? 'error';
  FOREACH field_name IN ARRAY ARRAY['service','source','version','consent','healthRevision','status','delay'] LOOP
    ASSERT pg_temp.sync_rpc(ns,ticket,report-field_name) ? 'error',field_name;
    ASSERT pg_temp.sync_rpc(ns,ticket,report||jsonb_build_object(field_name,NULL)) ? 'error',field_name;
  END LOOP;
  FOREACH field_name IN ARRAY ARRAY['consent','version','healthRevision'] LOOP
    ASSERT pg_temp.sync_rpc(ns,ticket,report||jsonb_build_object(field_name,peer->field_name)) ? 'error',field_name;
  END LOOP;
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"service":"drive"},{"source":"bad"},{"healthRevision":[]},{"status":["retry"]},{"status":"ok"},
    {"status":"blocked"},{"status":"blocked","delay":-1},{"status":"error"},{"delay":0},{"delay":299},
    {"delay":86701},{"delay":300.5},{"delay":9999999999999999999999},{"delay":"300"},{"delay":true},
    {"seen":1},{"next":2},{"checked":3},{"events":[]},{"interval":300},{"enabled":true},{"health":null},
    {"error":"https://synthetic.invalid/secret"},{"token":"synthetic-secret"},{"status":"synthetic-secret"}]')
  LOOP
    rejected := pg_temp.sync_rpc(ns,ticket,report||bad);
    ASSERT rejected ? 'error' AND position('synthetic' IN rejected::text)=0,bad::text;
  END LOOP;
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=calendar AND pg_temp.sync_rpc(ns,ticket)=prior;

  -- An initial failure does not fabricate a successful scan. A competing
  -- report from that same attempt loses, but an approved scan can finish.
  before_ms := floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  reported := pg_temp.sync_rpc(ns,ticket,report);
  seen_ms := (reported#>>'{health,seen}')::bigint;
  ASSERT seen_ms BETWEEN before_ms AND floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  ASSERT reported->'health'=jsonb_build_object('status','retry','seen',seen_ms,'next',seen_ms+300000);
  ASSERT reported-ARRAY['health','healthRevision']=calendar-ARRAY['health','healthRevision'];
  ASSERT (reported->>'healthRevision')::uuid<>(calendar->>'healthRevision')::uuid;
  ASSERT pg_temp.sync_rpc(ns,ticket)=jsonb_set(prior,'{connections,0,health}',reported->'health');
  ASSERT pg_temp.sync_rpc(ns,ticket,report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(calendar,'blocked',0)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=reported;

  prior := pg_temp.sync_rpc(ns,ticket);
  packet := pg_temp.packet(calendar,'apply',batch);
  ASSERT pg_temp.sync_rpc(ns,ticket,packet-'consent') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet-'version') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('consent',peer->'consent')) ? 'error';
  saved := pg_temp.sync_rpc(ns,ticket,packet);
  ASSERT saved @> '{"enabled":true,"count":2}' AND (saved->>'checked')::bigint>0;
  -- A legacy worker still applies the full snapshot without an interval.
  ASSERT saved @> '{"health":null}' AND saved->'healthRevision'<>reported->'healthRevision';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported)) ? 'error';
  ASSERT saved->'consent'=calendar->'consent' AND saved->'version'<>calendar->'version';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"events":[]}') ? 'error';
  profile := pg_temp.sync_rpc(ns,ticket);
  ASSERT profile->'revision'<>prior->'revision' AND jsonb_array_length(profile->'entries')=3;
  ASSERT profile @> '{"calendar":1,"semantic":false,"mail":false,"entries":[{"title":"Manual","detail":"Calendar"},
    {"title":"Remote","status":"ready","detail":"Google Calendar","sources":[]},{"title":"Second"}]}';
  SELECT e->>'id' INTO STRICT meeting_id FROM jsonb_array_elements(profile->'entries') e WHERE e->>'title'='Remote';
  SELECT e->>'id' INTO STRICT second_id FROM jsonb_array_elements(profile->'entries') e WHERE e->>'title'='Second';
  ASSERT position(lookup->>'source' IN profile::text)=0 AND position(saved->>'consent' IN profile::text)=0;

  -- A no-op scan advances the write fence without invalidating the UI
  -- revision, changing row IDs or reordering the visible list.
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'apply',jsonb_build_array(second,meeting)));
  ASSERT calendar->'version'<>saved->'version' AND calendar->'consent'=saved->'consent';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'apply','[]')) ? 'error';
  profile := jsonb_set(profile,'{connections,0,checked}',calendar->'checked');
  ASSERT pg_temp.sync_rpc(ns,ticket)=profile;

  -- A valid first update followed by a malformed item cannot update,
  -- truncate, mark checked or consume the version of the previous snapshot.
  packet := pg_temp.packet(calendar,'apply',batch);
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"id":null},{"id":"ABC"},{"title":null},{"title":" "},{"title":"line\nbreak"},{"start":-1},
    {"start":1.2},{"start":"100"},{"end":null},{"end":0},{"start":1,"end":1},{"body":"unexpected"}]')
  LOOP
    ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('events',jsonb_build_array(
      meeting||'{"title":"Partial"}',second||bad))) ? 'error',bad::text;
  END LOOP;
  FOR bad IN SELECT * FROM jsonb_array_elements(jsonb_build_array(
    NULL,'{}'::jsonb,'[null]'::jsonb,jsonb_build_array(meeting,meeting),jsonb_build_array(meeting-'end'),
    jsonb_build_array(meeting||jsonb_build_object('title',repeat('a',181))),
    (SELECT jsonb_agg(meeting||jsonb_build_object('id',lpad(to_hex(i),32,'0'))) FROM generate_series(1,101) i)))
  LOOP
    ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('events',bad)) ? 'error';
  END LOOP;
  ASSERT pg_temp.sync_rpc(ns,ticket,packet-'events') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"partial":true}') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=calendar AND pg_temp.sync_rpc(ns,ticket)=profile;

  -- The server stamps a successful scan and the corresponding health
  -- together. Neither malformed data nor an invalid interval can clear rows.
  FOR bad IN SELECT * FROM jsonb_array_elements('[null,"300",true,{},[],0,299,300.5,86401,99999999999999999999]')
  LOOP
    ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('events','[]'::jsonb,'interval',bad)) ? 'error';
  END LOOP;
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"interval":300,"events":[null]}') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"interval":300,"health":{"status":"ok"}}') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=calendar AND pg_temp.sync_rpc(ns,ticket)=profile;
  before_ms := ratchet_private.agenda_ms(clock_timestamp());
  reported := pg_temp.sync_rpc(ns,ticket,packet||'{"interval":86400}');
  seen_ms := (reported->>'checked')::bigint;
  ASSERT seen_ms BETWEEN before_ms AND ratchet_private.agenda_ms(clock_timestamp());
  ASSERT reported->'health'=jsonb_build_object('status','ok','seen',seen_ms,'next',seen_ms+86400000);
  ASSERT reported->'healthRevision'<>calendar->'healthRevision' AND reported->'version'<>calendar->'version';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(calendar)) ? 'error';
  profile := jsonb_set(jsonb_set(profile,'{connections,0,checked}',reported->'checked'),
    '{connections,0,health}',reported->'health');
  ASSERT pg_temp.sync_rpc(ns,ticket)=profile;
  ASSERT (profile#>'{connections,0}')-ARRAY['id','hint','service','label','checked','count','enabled','health']='{}'::jsonb;
  FOREACH field_name IN ARRAY ARRAY['consent','version','healthRevision','source'] LOOP
    ASSERT position(reported->>field_name IN profile::text)=0,field_name;
  END LOOP;

  -- Retry changes only health. Blocked grants retain the last successful
  -- data but even a freshly polled version cannot silently resume them.
  pending := pg_temp.packet(reported,'apply','[]');
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported,'retry',86700));
  seen_ms := (calendar#>>'{health,seen}')::bigint;
  ASSERT calendar->'health'=jsonb_build_object('status','retry','seen',seen_ms,'next',seen_ms+86700000);
  ASSERT calendar-ARRAY['health','healthRevision']=reported-ARRAY['health','healthRevision'];
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported,'blocked',0)) ? 'error';
  report := pg_temp.report(calendar,'blocked',0);
  before_ms := ratchet_private.agenda_ms(clock_timestamp());
  blocked := pg_temp.sync_rpc(ns,ticket,report);
  seen_ms := (blocked#>>'{health,seen}')::bigint;
  ASSERT seen_ms BETWEEN before_ms AND ratchet_private.agenda_ms(clock_timestamp());
  ASSERT blocked->'health'=jsonb_build_object('status','blocked','seen',seen_ms,'next',0);
  ASSERT blocked->'version'<>calendar->'version' AND blocked->'healthRevision'<>calendar->'healthRevision';
  -- Old workers only understand enabled. A blocked status must prevent their next read.
  ASSERT blocked->'enabled'='false'::jsonb;
  ASSERT blocked-ARRAY['health','healthRevision','version','enabled']
    =calendar-ARRAY['health','healthRevision','version','enabled'];
  ASSERT pg_temp.sync_rpc(ns,ticket,pending) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(blocked,'apply','[]')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(blocked,'apply','[]')||'{"interval":300}') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(blocked)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(blocked,'blocked',0)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'enable')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=blocked;
  ASSERT pg_temp.sync_rpc(ns,ticket)=jsonb_set(profile,'{connections,0,health}',blocked->'health');

  -- Only explicit renewal replaces the grant and the UI handle. Neither
  -- old UI controls nor late replies can modify the renewed source.
  saved := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(blocked,'enable'));
  ASSERT saved @> '{"enabled":true,"count":2,"health":null}' AND saved->'checked'=blocked->'checked';
  FOREACH field_name IN ARRAY ARRAY['consent','version','healthRevision'] LOOP
    ASSERT (saved->>field_name)::uuid<>(blocked->>field_name)::uuid,field_name;
  END LOOP;
  prior := pg_temp.sync_rpc(ns,ticket);
  ASSERT prior->'revision'<>profile->'revision' AND prior->'entries'=profile->'entries';
  ASSERT prior#>'{connections,0,id}'<>profile#>'{connections,0,id}';
  ASSERT prior @> '{"connections":[{"health":null,"enabled":true}]}';
  packet := jsonb_build_object('action','disconnect','id',profile#>'{connections,0,id}','revision',profile->'revision');
  ASSERT pg_temp.sync_rpc(ns,ticket,packet) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('revision',prior->'revision')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(saved)||jsonb_build_object('consent',blocked->'consent')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=saved;
  calendar := saved;

  -- Different sources can poll independently. Metadata has a modified
  -- timestamp only. The same item ID may occur in every collection.
  FOREACH remote IN ARRAY ARRAY['drive','github','calendar'] LOOP
    other := pg_temp.sync_rpc(ns,ticket,lookup||jsonb_build_object('service',remote,
      'source',repeat(CASE remote WHEN 'drive' THEN 'b' WHEN 'github' THEN 'c' ELSE 'd' END,64)));
    other := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(other,'enable'));
    IF remote<>'calendar' THEN
      ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(other,'apply',jsonb_build_array(meeting))) ? 'error';
      batch := jsonb_build_array((entry-'end')||jsonb_build_object('title',remote,'start',1000));
    ELSE
      batch := jsonb_build_array(entry||'{"title":"Other calendar"}');
    END IF;
    other := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(other,'apply',batch));
    ASSERT other @> '{"count":1,"enabled":true}';
    IF remote='drive' THEN drive := other; ELSIF remote='github' THEN github := other; END IF;
  END LOOP;
  profile := pg_temp.sync_rpc(ns,ticket);
  ASSERT profile @> '{"calendar":1,"entries":[{"title":"drive","detail":"Google Drive","due":1000},
    {"title":"github","detail":"GitHub"},{"title":"Other calendar"}]}';
  ASSERT jsonb_array_length(profile->'entries')=6;
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(drive,'apply','[]')||jsonb_build_object(
    'source',github->'source','service','github','version',github->'version')) ? 'error';
  profile := pg_temp.sync_rpc(ns,ticket,jsonb_build_object('action','calendar','revision',profile->'revision',
    'events',jsonb_build_array(entry||'{"title":"Reimported"}')));
  ASSERT jsonb_array_length(profile->'entries')=6 AND profile @> '{"calendar":1,"entries":[{"title":"Reimported"}]}';

  -- Explicit local decisions survive title/time changes and repeated
  -- checks. Omitting a remote row from a complete scan deletes that row.
  profile := pg_temp.sync_rpc(ns,ticket,jsonb_build_object('action','done','id',meeting_id,'revision',profile->'revision'));
  profile := pg_temp.sync_rpc(ns,ticket,jsonb_build_object('action','dismiss','id',second_id,'revision',profile->'revision'));
  meeting := meeting||jsonb_build_object('title','Moved','start',ratchet_private.agenda_ms(now()+interval '30 minutes'));
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'apply',jsonb_build_array(meeting,second)));
  ASSERT calendar->>'count'='2';
  profile := pg_temp.sync_rpc(ns,ticket);
  ASSERT profile->'entries' @> jsonb_build_array(jsonb_build_object('title','Moved','status','done',
    'id',meeting_id,'due',meeting->'start'));
  ASSERT jsonb_array_length(profile->'entries')=5 AND NOT profile @> '{"entries":[{"title":"Second"}]}';
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'apply',jsonb_build_array(meeting)));
  ASSERT calendar->>'count'='1';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_entries WHERE id=second_id::uuid);
  drive := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(drive,'apply','[]'));
  ASSERT drive->>'count'='0';
  profile := pg_temp.sync_rpc(ns,ticket);
  ASSERT jsonb_array_length(profile->'entries')=4 AND NOT profile @> '{"entries":[{"title":"drive"}]}';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(github,'status'))=github;

  -- Stop from before the last scan must still win. Neither the old
  -- in-flight packet nor a new version plus an old consent may write.
  packet := pg_temp.packet(calendar,'apply','[]');
  reported := pg_temp.sync_rpc(ns,ticket,pg_temp.report(calendar));
  ASSERT reported @> '{"health":{"status":"retry"}}';
  report := pg_temp.report(reported);
  stopped := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'stop'));
  ASSERT stopped @> '{"enabled":false,"count":1}' AND stopped->'version'<>calendar->'version';
  ASSERT stopped @> '{"health":null}' AND stopped->'healthRevision'<>reported->'healthRevision';
  ASSERT pg_temp.sync_rpc(ns,ticket,report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(stopped)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(stopped,'blocked',0)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(stopped,'apply','[]')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'enable')) ? 'error';
  SELECT jsonb_set(profile,ARRAY['connections',(pos-1)::text,'enabled'],'false') INTO STRICT profile
    FROM jsonb_array_elements(profile->'connections') WITH ORDINALITY t(item,pos) WHERE item->>'hint'='aaaaaaaa';
  ASSERT pg_temp.sync_rpc(ns,ticket)=profile;
  saved := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(stopped,'enable'));
  ASSERT saved @> '{"enabled":true,"count":1}' AND saved->'consent'<>calendar->'consent';
  ASSERT saved @> '{"health":null}' AND saved->'healthRevision'<>stopped->'healthRevision';
  ASSERT pg_temp.sync_rpc(ns,ticket,report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('version',saved->'version')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'stop')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'remove')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=saved;
  reported := pg_temp.sync_rpc(ns,ticket,pg_temp.report(saved));
  ASSERT reported @> '{"health":{"status":"retry"}}';
  missing := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'remove'));
  ASSERT missing @> '{"consent":null,"count":0,"enabled":false,"checked":null}';
  ASSERT NOT (missing ?| ARRAY['health','healthRevision']);
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=missing;
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'apply',batch)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'enable')) ? 'error';
  profile := pg_temp.sync_rpc(ns,ticket);
  ASSERT jsonb_array_length(profile->'entries')=3 AND profile @> '{"calendar":1,"entries":[
    {"title":"Reimported"},{"title":"Other calendar"},{"title":"github"}]}';
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(missing,'enable'));
  ASSERT calendar->'consent'<>saved->'consent' AND calendar->>'count'='0';
  ASSERT calendar @> '{"health":null,"checked":null}';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'remove')) ? 'error';

  -- Six persisted grants per owner, including stopped grants.
  FOR n IN 1..3 LOOP
    saved := pg_temp.sync_rpc(ns,ticket,lookup||jsonb_build_object('source',repeat(n::text,64)));
    saved := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'enable'));
    IF n<3 THEN
      ASSERT saved->>'enabled'='true';
      ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(saved,'stop'))->>'enabled'='false';
    ELSE
      ASSERT saved ? 'error';
    END IF;
  END LOOP;
  ASSERT (SELECT count(*) FROM ratchet_private.agenda_sources WHERE owner=account_id)=6;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.events WHERE space=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.objects WHERE space=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.audit WHERE installation=ns);

  -- The inbox can stop just one connection. It never needs a worker grant
  -- or full source key, and a new authorization replaces the UI handle.
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'apply',jsonb_build_array(meeting,second))
    ||'{"interval":300}');
  profile := pg_temp.sync_rpc(ns,ticket);
  SELECT value INTO STRICT saved FROM jsonb_array_elements(profile->'connections') WHERE value->>'hint'='aaaaaaaa';
  ASSERT saved @> '{"enabled":true,"service":"calendar","count":2}' AND saved->>'checked' IS NOT NULL;
  ASSERT saved->'health'=jsonb_build_object('status','ok','seen',saved->'checked','next',(saved->>'checked')::bigint+300000);
  ASSERT position(calendar->>'consent' IN profile::text)=0 AND position(lookup->>'source' IN profile::text)=0;
  -- Local labels help distinguish multiple connections. No secrets, changes
  -- to the worker version or names in the provider's activity are needed.
  packet := jsonb_build_object('action','name-source','id',saved->'id','revision',profile->'revision','label','Personal calendar');
  ASSERT pg_temp.sync_rpc(ns,member,team||packet||jsonb_build_object('revision',peer_profile->'revision')) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"label":null}') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"label":"   "}') ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('label',repeat('x',49))) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"enabled":true}') ? 'error';
  prior := pg_temp.sync_rpc(ns,ticket,packet);
  ASSERT prior->'entries'=profile->'entries' AND prior->'revision'<>profile->'revision';
  ASSERT prior @> '{"connections":[{"hint":"aaaaaaaa","label":"Personal calendar","enabled":true}]}';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)=calendar;
  ASSERT pg_temp.sync_rpc(ns,ticket,packet) ? 'error';
  profile := pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('revision',prior->'revision','label',''));
  ASSERT NOT profile @> '{"connections":[{"label":"Personal calendar"}]}';
  packet := jsonb_build_object('action','disconnect','id',saved->'id','revision',profile->'revision');
  ASSERT pg_temp.sync_rpc(ns,member,team||packet||jsonb_build_object('revision',peer_profile->'revision')) ? 'error';
  -- A report racing a UI disconnect cannot invalidate that disconnect.
  reported := pg_temp.sync_rpc(ns,ticket,pg_temp.report(calendar));
  ASSERT reported @> '{"health":{"status":"retry"}}';
  prior := pg_temp.sync_rpc(ns,ticket,packet);
  ASSERT prior @> '{"connections":[{"hint":"aaaaaaaa","enabled":false,"count":2,"health":null}]}';
  ASSERT prior->'entries'=profile->'entries';
  stopped := pg_temp.sync_rpc(ns,ticket,lookup);
  ASSERT stopped @> '{"health":null,"enabled":false}' AND stopped->'healthRevision'<>reported->'healthRevision';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(stopped)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'apply',batch)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,packet||'{"action":"erase-source"}') ? 'error';
  calendar := pg_temp.sync_rpc(ns,ticket,pg_temp.packet(pg_temp.sync_rpc(ns,ticket,lookup),'enable'));
  profile := pg_temp.sync_rpc(ns,ticket);
  packet := packet||jsonb_build_object('action','erase-source','revision',profile->'revision');
  ASSERT pg_temp.sync_rpc(ns,ticket,packet) ? 'error';
  SELECT value INTO STRICT saved FROM jsonb_array_elements(profile->'connections') WHERE value->>'hint'='aaaaaaaa';
  reported := pg_temp.sync_rpc(ns,ticket,pg_temp.report(calendar,'blocked',0));
  ASSERT reported @> '{"enabled":false,"health":{"status":"blocked"}}';
  profile := pg_temp.sync_rpc(ns,ticket,packet||jsonb_build_object('id',saved->'id'));
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.report(reported)) ? 'error';
  ASSERT NOT (pg_temp.sync_rpc(ns,ticket,lookup) ?| ARRAY['health','healthRevision']);
  ASSERT jsonb_array_length(profile->'connections')=5 AND jsonb_array_length(profile->'entries')=3;
  ASSERT profile @> '{"calendar":1,"entries":[{"title":"Reimported"},{"title":"Other calendar"},{"title":"github"}]}';

  -- Revocation erases this owner's grants. Restoring a role never restores
  -- consent, even for an authenticated worker with a formerly valid packet.
  report := pg_temp.report(github);
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(github,'status'))=github;
  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns AND tenant='default' AND username='owner';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup)->>'error'='Insufficient permissions';
  ASSERT pg_temp.sync_rpc(ns,ticket,report)->>'error'='Insufficient permissions';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_sources WHERE owner=account_id);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.agenda_entries WHERE owner=account_id);
  UPDATE ratchet_private.accounts SET role='operator' WHERE installation=ns AND tenant='default' AND username='owner';
  ASSERT pg_temp.sync_rpc(ns,ticket,pg_temp.packet(calendar,'apply',batch)) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,report) ? 'error';
  ASSERT pg_temp.sync_rpc(ns,ticket,lookup) @> '{"enabled":false,"consent":null,"count":0}';
  ASSERT pg_temp.sync_rpc(ns,member,team||lookup)=peer AND pg_temp.sync_rpc(ns,member,team)=peer_profile;
END $$;
ROLLBACK;
