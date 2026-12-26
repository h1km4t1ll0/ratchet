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
