-- The approved draft, replacement checkpoint and two new events must agree.
-- Abort the last insert once to exercise rollback after the header is visible.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.interrupt_task_finish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('ratchet_test.fail_finish',true)='yes' AND NEW.value LIKE '%"taskReport"%' THEN
    ASSERT (SELECT count(*) FROM ratchet_private.events WHERE space=NEW.space AND key=NEW.key)=1;
    RAISE EXCEPTION 'Interrupted final answer' USING ERRCODE='P0072';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER interrupt_task_finish BEFORE INSERT ON ratchet_private.events
  FOR EACH ROW EXECUTE FUNCTION pg_temp.interrupt_task_finish();
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  run_id text := repeat('a',32);
  expected text := repeat('b',32);
  revision text := repeat('c',32);
  draft text := E'Conclusion\n雪 NUL here. Literal \\u0000.';
  prior jsonb := jsonb_build_object('id','notes','runId',run_id,'revision',expected,
    'phases',2,'completed',1,'status','running','updated',1,'attempt','','active',0,
    'checkpoint','First','evidence',jsonb_build_array('First'),'callLimit',5,'callsUsed',4,
    'reviewState','approved','repairs',1,'reviewNote','Checked against the notes.',
    'reviewKey',repeat('e',32),'reviewDraft',draft);
  following jsonb := (prior-'reviewDraft') || jsonb_build_object('status','completed',
    'revision',revision,'updated',2,'completed',2,'checkpoint',draft,
    'evidence',jsonb_build_array('First',draft));
  header jsonb := jsonb_build_object('role','user','time',2,'content','Phase 2 of 2',
    'taskRun',run_id,'phase',2,'phases',2);
  answer jsonb := jsonb_build_object('role','assistant','time',3,'content',draft,
    'taskReport',run_id,'attempt',repeat('d',32),'base',1);
  original text := replace(prior::text,'NUL',E'\\u0000');
  saved text := replace(following::text,'NUL',E'\\u0000');
  transcript text := replace(concat_ws(chr(10),header::text,answer::text,''),'NUL',E'\\u0000');
  batch text := saved || chr(10) || transcript;
  mutation jsonb; invalid text; bad text;
BEGIN
  ASSERT current_user='ratchet_api';
  -- Keep the same metadata on both records so an equality check alone
  -- cannot accidentally authorize a rejected or incomplete review.
  FOREACH mutation IN ARRAY ARRAY[
      '{"reviewState":"rejected"}'::jsonb, '{"reviewState":null}', '{"repairs":2}',
      '{"repairs":"1"}', '{"reviewKey":"bad"}', '{"reviewNote":""}', '{"reviewNote":false}',
      '{"active":1}', '{"attempt":"unfinished"}', '{"partner":1}', '{"staged":2}', '{"held":null}'] LOOP
    invalid := replace((prior || mutation)::text,'NUL',E'\\u0000');
    bad := replace((following || mutation)::text,'NUL',E'\\u0000') || chr(10) || transcript;
    ASSERT public.ratchet('task-write',ns,'',invalid)->>'value'='saved';
    BEGIN
      PERFORM public.ratchet('task-finish',ns,expected,bad);
      ASSERT false, 'accepted incomplete review';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    ASSERT public.ratchet('get',ns,'task','')->>'value'=invalid;
    ASSERT public.ratchet('task-write',ns,expected,'')->>'value'='saved';
  END LOOP;

  ASSERT public.ratchet('task-write',ns,'',original)->>'value'='saved';
  ASSERT public.ratchet('task-finish',ns,revision,batch)->>'value'='stale';
  ASSERT public.ratchet('task-finish',ns||':team',expected,batch)->>'value'='stale';
  FOREACH bad IN ARRAY ARRAY[
      saved || chr(10) || replace(transcript,'Conclusion','Unreviewed answer'),
      saved || chr(10) || replace(transcript,E'\\u0000 here',E'\\uFFFD here'),
      replace(saved,'Conclusion','Altered evidence') || chr(10) || transcript,
      replace(batch,'Phase 2 of 2','Phase 1 of 2'), replace(batch,'"base": 1','"base": 0'),
      replace(batch,'"notes"','"other"'), replace(batch,revision,expected),
      replace(batch,'"callsUsed": 4','"callsUsed": 0'), replace(batch,'First','Changed'),
      replace(batch,'Checked against the notes.','Unverified.'), replace(batch,repeat('e',32),run_id),
      replace(batch,'"completed": 2','"completed": 1'), replace(batch,'"status": "completed"','"status": "running"'),
      '{"reviewDraft":"Still private",' || substr(batch,2),
      replace(batch,'"role": "assistant"','"role": "user", "role": "assistant"'),
      replace(batch,repeat('d',32),revision), left(batch,-1), batch || chr(10),
      saved || chr(10) || header::text || chr(10) || transcript] LOOP
    ASSERT bad <> batch;
    BEGIN
      PERFORM public.ratchet('task-finish',ns,expected,bad);
      ASSERT false, 'accepted changed publication';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
  END LOOP;
  PERFORM set_config('ratchet_test.fail_finish','yes',true);
  BEGIN
    PERFORM public.ratchet('task-finish',ns,expected,batch);
    ASSERT false, 'missing failure on final insert';
  EXCEPTION WHEN SQLSTATE 'P0072' THEN NULL;
  END;
  ASSERT public.ratchet('get',ns,'task','')->>'value'=original;
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'='';
  PERFORM set_config('ratchet_test.fail_finish','no',true);
  ASSERT public.ratchet('task-finish',ns,expected,batch)->>'value'='saved';
  ASSERT public.ratchet('task-finish',ns,expected,batch)->>'value'='stale';
  BEGIN
    PERFORM public.ratchet('task-finish',ns,revision,batch);
    ASSERT false, 'finished a completed task twice';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  ASSERT public.ratchet('get',ns,'task','')->>'value'=saved;
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'=transcript;
  ASSERT public.ratchet('get',ns||':team','sessions/notes','')->>'value'='';

  -- Approval without repair. The engine trims leading Unicode whitespace
  -- and keeps the first 1,024 characters, ending exactly at the escaped NUL.
  ns := ns||':team';
  draft := chr(12288) || repeat('雪',1023) || 'NULtail';
  original := replace((prior || jsonb_build_object('repairs',0,'reviewDraft',draft))::text,'NUL',E'\\u0000');
  saved := replace((following || jsonb_build_object('repairs',0,'checkpoint',repeat('雪',1023)||'NUL',
    'evidence',jsonb_build_array('First',repeat('雪',1023)||'NUL')))::text,'NUL',E'\\u0000');
  transcript := header::text || chr(10) ||
    replace((answer || jsonb_build_object('content',draft))::text,'NUL',E'\\u0000') || chr(10);
  batch := saved || chr(10) || transcript;
  ASSERT public.ratchet('task-write',ns,'',original)->>'value'='saved';
  ASSERT public.ratchet('task-finish',ns,expected,batch)->>'value'='saved';
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'=transcript;
END $$;

-- A private single-file mission has no earlier reports. Only its approved
-- draft can create the first checkpoint and the two transcript rows.
DO $$
DECLARE
  ns text;
  run_id text := repeat('a',32);
  expected text := repeat('b',32);
  revision text := repeat('c',32);
  draft text := '{"title":"Update 雪","summary":"Correct the count.","edits":[]}';
  base jsonb := jsonb_build_object('id','mission','runId',run_id,'revision',expected,
    'prompt','Fix the count','error','','phases',1,'completed',0,'parallelism',1,
    'status','running','updated',1,'attempt','','active',0,'checkpoint','','callLimit',4,
    'reviewState','approved','reviewNote','Checked against the source.',
    'reviewKey',repeat('e',32),'reviewDraft',draft,'missionSource',repeat('f',64));
  completion jsonb := jsonb_build_object('status','completed','revision',revision,'updated',2,
    'completed',1,'checkpoint',draft,'dependencies','[[]]'::jsonb,'evidence',jsonb_build_array(draft));
  header jsonb := jsonb_build_object('role','user','time',2,'content','Phase 1 of 1',
    'taskRun',run_id,'phase',1,'phases',1);
  answer jsonb := jsonb_build_object('role','assistant','time',3,'content',draft,
    'taskReport',run_id,'attempt',repeat('d',32),'base',0);
  transcript text := concat_ws(chr(10),header::text,answer::text,'');
  profile jsonb; usage jsonb; prior jsonb; following jsonb; mutation jsonb; invalid jsonb;
  batch text; bad text;
BEGIN
  FOREACH profile IN ARRAY ARRAY[
      '{"repairs":0,"callsUsed":2,"workerCalls":[0,0,0,1,1]}'::jsonb,
      '{"repairs":1,"callsUsed":3,"workerCalls":[0,0,0,2,1],"missionRepair":1}',
      '{"repairs":1,"callsUsed":4,"workerCalls":[0,0,0,2,2]}'] LOOP
    ns := 'test_' || replace(gen_random_uuid()::text,'-','');
    usage := jsonb_build_object('callsUsed',profile->'callsUsed','meteredCalls',1,'reportedTokens',17);
    prior := base || profile || usage || jsonb_build_object('phaseUsage',jsonb_build_array(usage));
    following := (prior-'reviewDraft') || completion;
    batch := following::text || chr(10) || transcript;

    -- Corrupt the locked record and preserve those same fields in the result.
    -- Matching the publication alone would admit these invalid profiles.
    FOREACH mutation IN ARRAY ARRAY[
        '{"id":"notes"}'::jsonb, '{"callLimit":16}', '{"parallelism":2}', '{"autoResume":1}',
        '{"inspect":1}', '{"reviewPath":"src/a.rt"}', '{"held":null}', '{"staged":1}',
        '{"checkpoint":"earlier"}', '{"evidence":[]}', '{"dependencies":[[]]}', '{"outline":[]}',
        '{"reviewState":"rejected"}', '{"missionSource":null}', '{"missionSource":"short"}',
        jsonb_build_object('missionSource',repeat('A',64)),
        '{"workerCalls":[1,0,0,0,1]}', '{"workerCalls":[0,0,0,2,0]}', '{"workerCalls":[1,1]}',
        '{"missionRepair":0}', '{"missionRepair":true}', '{"callsUsed":1}', '{"phaseUsage":[]}',
        '{"phaseUsage":[{"callsUsed":1,"meteredCalls":1,"reportedTokens":17}]}',
        '{"meteredCalls":0,"phaseUsage":[{"callsUsed":2,"meteredCalls":0,"reportedTokens":17}]}',
        '{"meteredCalls":3,"phaseUsage":[{"callsUsed":2,"meteredCalls":3,"reportedTokens":17}]}',
        jsonb_build_object('repairs',1-(profile->>'repairs')::int)] LOOP
      invalid := prior || mutation;
      bad := ((invalid-'reviewDraft') || completion)::text || chr(10) || transcript;
      ASSERT public.ratchet('task-write',ns,'',invalid::text)->>'value'='saved';
      BEGIN
        PERFORM public.ratchet('task-finish',ns,expected,bad);
        ASSERT false, 'accepted invalid mission ' || mutation::text;
      EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
      END;
      ASSERT public.ratchet('get',ns,'task','')->>'value'=invalid::text;
      ASSERT public.ratchet('get',ns,'sessions/mission','')->>'value'='';
      ASSERT public.ratchet('task-write',ns,expected,'')->>'value'='saved';
    END LOOP;

    ASSERT public.ratchet('task-write',ns,'',prior::text)->>'value'='saved';
    BEGIN
      PERFORM public.ratchet('task-publish',ns,expected,batch);
      ASSERT false, 'accepted mission without final review publication';
    EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
    END;
    FOREACH bad IN ARRAY ARRAY[
        (following-'dependencies')::text || chr(10) || transcript,
        (following || '{"dependencies":[[1]]}')::text || chr(10) || transcript,
        (following || '{"evidence":[]}')::text || chr(10) || transcript,
        (following-'missionSource')::text || chr(10) || transcript,
        (following || '{"callsUsed":0}')::text || chr(10) || transcript,
        replace(batch,'Phase 1 of 1','Phase 1 of 4'), replace(batch,'"base": 0','"base": 1'),
        following::text || chr(10) || replace(transcript,'Update 雪','Unreviewed'),
        following::text || chr(10) || header::text || chr(10) || transcript] LOOP
      ASSERT bad <> batch;
      BEGIN
        PERFORM public.ratchet('task-finish',ns,expected,bad);
        ASSERT false, 'accepted altered mission result';
      EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
      END;
    END LOOP;
    PERFORM set_config('ratchet_test.fail_finish','yes',true);
    BEGIN
      PERFORM public.ratchet('task-finish',ns,expected,batch);
      ASSERT false, 'missing failure on final insert';
    EXCEPTION WHEN SQLSTATE 'P0072' THEN NULL;
    END;
    ASSERT public.ratchet('get',ns,'task','')->>'value'=prior::text;
    ASSERT public.ratchet('get',ns,'sessions/mission','')->>'value'='';
    PERFORM set_config('ratchet_test.fail_finish','no',true);
    ASSERT public.ratchet('task-finish',ns,expected,batch)->>'value'='saved';
    ASSERT public.ratchet('task-finish',ns,expected,batch)->>'value'='stale';
    ASSERT public.ratchet('get',ns,'task','')->>'value'=following::text;
    ASSERT public.ratchet('get',ns,'sessions/mission','')->>'value'=transcript;
  END LOOP;
END $$;
ROLLBACK;
