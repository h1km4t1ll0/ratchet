-- A late write must neither roll back a checkpoint nor recreate a deleted task.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  peer text := ns || ':team';
  operation text;
  invalid text;
  run_id text := repeat('1',32);
  first_rev text := repeat('a',32);
  next_rev text := repeat('b',32);
  legacy jsonb := jsonb_build_object('id','notes','runId',run_id,'prompt','Review','phases',2,
    'completed',0,'status','running','updated',1,'error','','active',0,'checkpoint','',
    'callLimit',4,'callsUsed',0,'meteredCalls',0,'reportedTokens',0);
  initial_task text := (legacy || jsonb_build_object('revision',first_rev))::text;
  rival text := (legacy || jsonb_build_object('runId',repeat('2',32),'revision',repeat('c',32)))::text;
  saved_phase text := (legacy || jsonb_build_object('revision',next_rev,'completed',1,
    'callsUsed',1,'checkpoint','First report'))::text;
  late_stop text := (legacy || jsonb_build_object('revision',repeat('d',32),'status','stopping'))::text;
  escaped text := replace(saved_phase,'First report',E'First\\u0000report');
BEGIN
  -- Only the fixture can install a pre-migration row without a revision.
  INSERT INTO ratchet_private.objects(space,key,value) VALUES(peer,'task',legacy::text);
  SET LOCAL ROLE ratchet_api;
  ASSERT current_user='ratchet_api';
  ASSERT public.ratchet('task-route',ns,'','http://model/one')->>'value'
    = encode(public.digest(convert_to('http://model/one','UTF8'),'sha256'),'hex');
  ASSERT public.ratchet('task-route',ns,'','http://model/two')->>'value'
    <> public.ratchet('task-route',ns,'','http://model/one')->>'value';
  FOREACH operation IN ARRAY ARRAY['put','append','delete'] LOOP
    BEGIN
      PERFORM public.ratchet(operation,peer,'task',CASE WHEN operation='delete' THEN '' ELSE rival END);
      ASSERT false, operation || ' bypassed task revision checks';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
  END LOOP;
  ASSERT public.ratchet('get',peer,'task','')->>'value'=legacy::text;

  -- Both starters observed an empty slot. Only the first insert may win.
  ASSERT public.ratchet('task-write',ns,'',initial_task)->>'value'='saved';
  ASSERT public.ratchet('task-write',ns,'',rival)->>'value'='stale';
  FOREACH invalid IN ARRAY ARRAY[initial_task,legacy::text,
      (legacy || '{"revision":null}'::jsonb)::text,
      (legacy || '{"revision":12345678901234567890123456789012}'::jsonb)::text,
      (legacy || '{"revision":"not-a-version"}'::jsonb)::text] LOOP
    BEGIN
      PERFORM public.ratchet('task-write',ns,first_rev,invalid);
      ASSERT false, 'accepted missing, invalid or reused task revision';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
  END LOOP;
  ASSERT public.ratchet('get',ns,'task','')->>'value'=initial_task;

  -- An older engine's run ID works only until the first revision is stored.
  ASSERT public.ratchet('task-write',peer,first_rev,saved_phase)->>'value'='stale';
  ASSERT public.ratchet('task-write',peer,run_id,initial_task)->>'value'='saved';
  ASSERT public.ratchet('task-write',peer,run_id,late_stop)->>'value'='stale';

  -- Both tenants now have the same revision and run ID.
  ASSERT public.ratchet('task-write',ns,first_rev,saved_phase)->>'value'='saved';
  ASSERT public.ratchet('task-write',ns,first_rev,late_stop)->>'value'='stale';
  ASSERT public.ratchet('task-write',ns,first_rev,'')->>'value'='stale';
  ASSERT public.ratchet('get',ns,'task','')->>'value'=saved_phase;
  ASSERT public.ratchet('task-write',peer,next_rev,'')->>'value'='stale';
  ASSERT public.ratchet('task-write',ns,next_rev,'')->>'value'='saved';
  ASSERT public.ratchet('task-write',ns,next_rev,late_stop)->>'value'='stale';
  ASSERT public.ratchet('get',ns,'task','')->>'value'='';
  ASSERT public.ratchet('get',peer,'task','')->>'value'=initial_task;
  ASSERT public.ratchet('task-write',peer,first_rev,escaped)->>'value'='saved';
  ASSERT public.ratchet('get',peer,'task','')->>'value'=escaped;
  ASSERT public.ratchet('task-write',peer,next_rev,'')->>'value'='saved';
END $$;
ROLLBACK;

-- Fail the final event after the header and trace have reached the table.
-- The test transaction also removes this fixture trigger.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.fail_task_publish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ratchet_test.fail_publish',true)='yes' AND NEW.value LIKE '%"taskReport"%' THEN
    ASSERT (SELECT count(*) FROM ratchet_private.events WHERE space=NEW.space AND key=NEW.key)=3;
    RAISE EXCEPTION 'Interrupted publication' USING ERRCODE='P0071';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fail_task_publish BEFORE INSERT ON ratchet_private.events
  FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_task_publish();
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  run_id text := repeat('a',32);
  expected text := repeat('b',32);
  revision text := repeat('c',32);
  report text := E'Note\n雪 NUL here. Literal \\u0000.';
  trace jsonb := jsonb_build_array(
    jsonb_build_object('role','action','time',1,'content','{"tool":"read","path":"notes.txt"}'),
    jsonb_build_object('role','observation','time',2,'content',report));
  held jsonb := jsonb_build_object('run',run_id,'first',2,'phase',3,'report',report,'trace',trace);
  prior jsonb := jsonb_build_object('revision',expected,'id','notes','runId',run_id,'parallelism',2,
    'phases',4,'completed',2,'active',0,'status','running','updated',2,'attempt','','staged',3,
    'checkpoint','Second','evidence',jsonb_build_array('First','Second'),'held',held,
    'callLimit',4,'callsUsed',3,'meteredCalls',3,'reportedTokens',100);
  following jsonb := (prior-'held'-'staged') || jsonb_build_object('revision',revision,'completed',3,
    'updated',3,'checkpoint',report,'evidence',jsonb_build_array('First','Second',report));
  header jsonb := jsonb_build_object('role','user','time',3,'content','Phase 3 of 4',
    'taskRun',run_id,'phase',3,'phases',4);
  answer jsonb := jsonb_build_object('role','assistant','time',4,'content',report,
    'taskReport',run_id,'base',2,'attempt',repeat('d',32));
  original text := replace(prior::text,'NUL',E'\\u0000');
  saved text := replace(following::text,'NUL',E'\\u0000');
  events text := replace(concat_ws(chr(10),header::text,(trace->0)::text,(trace->1)::text,
    answer::text,''),'NUL',E'\\u0000');
  batch text := saved || chr(10) || events;
  bad text;
BEGIN
  ASSERT public.ratchet('task-write',ns,'',original)->>'value'='saved';
  ASSERT public.ratchet('task-publish',ns,revision,batch)->>'value'='stale';
  ASSERT public.ratchet('task-publish',ns||':team',expected,batch)->>'value'='stale';
  FOREACH bad IN ARRAY ARRAY[
      left(batch,-1), batch || chr(10), replace(batch,revision,expected),
      '{"revision":"' || revision || '",' || substr(batch,2),
      replace(batch,'"notes"','"other"'), replace(batch,'"callsUsed": 3','"callsUsed": 0'),
      replace(batch,'First','Changed'), replace(batch,'Phase 3 of 4','Phase 2 of 4'),
      replace(batch,'"taskRun": "'||run_id||'"','"taskRun": "wrong"'),
      replace(batch,'"role": "observation"','"role": "user"'),
      replace(batch,(trace->0)::text||chr(10),''),
      replace(batch,'"base": 2','"base": 1'), replace(batch,repeat('d',32),'bad'),
      replace(batch,'"taskReport": "'||run_id||'"','"taskReport": "wrong"'),
      replace(batch,E'\\u0000 here',E'\\uFFFD here')] LOOP
    ASSERT bad <> batch;
    BEGIN
      PERFORM public.ratchet('task-publish',ns,expected,bad);
      ASSERT false, 'accepted malformed staged publication';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
  END LOOP;
  PERFORM set_config('ratchet_test.fail_publish','yes',true);
  BEGIN
    PERFORM public.ratchet('task-publish',ns,expected,batch);
    ASSERT false, 'missing failure at the final event';
  EXCEPTION WHEN SQLSTATE 'P0071' THEN NULL;
  END;
  ASSERT public.ratchet('get',ns,'task','')->>'value'=original;
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'='';
  PERFORM set_config('ratchet_test.fail_publish','no',true);
  ASSERT public.ratchet('task-publish',ns,expected,batch)->>'value'='saved';
  ASSERT public.ratchet('task-publish',ns,expected,batch)->>'value'='stale';
  ASSERT public.ratchet('get',ns,'task','')->>'value'=saved;
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'=events;
  ASSERT public.ratchet('get',ns||':team','sessions/notes','')->>'value'='';

  -- The engine trims Unicode whitespace before taking 1,024 characters.
  -- A no-tool phase publishes exactly the header and answer.
  ns := ns||':team';
  report := chr(12288) || repeat('雪',1024) || 'tail';
  held := held || jsonb_build_object('trace','[]'::jsonb,'report',report);
  original := (prior || jsonb_build_object('held',held))::text;
  saved := (following || jsonb_build_object('checkpoint',repeat('雪',1024),
    'evidence',jsonb_build_array('First','Second',repeat('雪',1024))))::text;
  events := header::text || chr(10) || (answer || jsonb_build_object('content',report))::text || chr(10);
  ASSERT public.ratchet('task-write',ns,'',original)->>'value'='saved';
  ASSERT public.ratchet('task-publish',ns,expected,saved||chr(10)||events)->>'value'='saved';
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'=events;
END $$;
ROLLBACK;
