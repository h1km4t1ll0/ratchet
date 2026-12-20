-- Exercise the actual RPC under the same role as the gateway. No fixture
-- data survives this transaction, even if a check fails halfway through.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  peer text := ns || ':team';
  k text := 'weekly';
  definition text := jsonb_build_object('id',k,'title','Weekly','prompt','private prompt',
    'script','private source','executable',repeat('a',64),'next',4)::text;
  request jsonb := jsonb_build_object('time',5,'source',definition,'scheduledFor',4,'next',12);
  current_job text;
  claim jsonb;
  sibling jsonb;
  manual jsonb;
  record jsonb;
  publish jsonb;
  row_data jsonb;
BEGIN
  PERFORM public.ratchet('put',ns,'jobs/'||k,definition);
  PERFORM public.ratchet('put',peer,'jobs/'||k,definition);
  FOREACH row_data IN ARRAY ARRAY[
      '{"scheduledFor":3}'::jsonb, '{"next":5}', '{"time":3}', '{"scheduledFor":0}',
      '{"source":"unreviewed"}', '{"scheduledFor":null}'] LOOP
    BEGIN
      PERFORM public.ratchet('run-reserve',ns,k,(request || row_data)::text);
      ASSERT false, 'Invalid claim succeeded';
    EXCEPTION WHEN raise_exception THEN NULL;
    END;
    ASSERT public.ratchet('get',ns,'jobs/'||k,'')->>'value'=definition;
    ASSERT public.ratchet('run-pending',ns,k,'')->>'value'='';
  END LOOP;
  claim := (public.ratchet('run-reserve',ns,k,request::text)->>'value')::jsonb;
  sibling := (public.ratchet('run-reserve',peer,k,request::text)->>'value')::jsonb;
  ASSERT claim->>'runId' <> sibling->>'runId';
  ASSERT claim->>'executable'=repeat('a',64) AND claim->>'phase'='reserved';
  ASSERT claim::text NOT LIKE '%private%';
  current_job := public.ratchet('get',ns,'jobs/'||k,'')->>'value';
  ASSERT current_job::jsonb = definition::jsonb || '{"next":12}'::jsonb;
  request := jsonb_build_object('time',6,'source',current_job,'scheduledFor',0,'next',12);
  BEGIN
    PERFORM public.ratchet('run-reserve',ns,k,request::text);
    ASSERT false, 'Double claim succeeded';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  record := jsonb_build_object('runId',claim->>'runId','ok',true,'result',E'line one\n雪');
  publish := jsonb_build_object('runId',claim->>'runId','phase','reserved','recovered',false);
  ASSERT public.ratchet('run-publish',ns,k,publish::text)->>'value'='stale';
  ASSERT public.ratchet('run-record',peer,k,record::text)->>'value'='stale';
  ASSERT public.ratchet('run-record',ns,'another',record::text)->>'value'='stale';
  ASSERT public.ratchet('run-record',ns,k,(record-'ok')::text)->>'value'='invalid';
  ASSERT public.ratchet('run-record',ns,k,record::text)->>'value'='recorded';
  ASSERT public.ratchet('run-record',ns,k,record::text)->>'value'='recorded';
  ASSERT public.ratchet('run-record',ns,k,(record||'{"result":"wrong"}')::text)->>'value'='stale';
  ASSERT NOT ((public.ratchet('run-pending',ns,k,'')->>'value')::jsonb ? 'result');
  ASSERT public.ratchet('run-publish',ns,k,(publish||'{"recovered":true}')::text)->>'value'='stale';
  publish := publish || '{"phase":"recorded"}';
  ASSERT public.ratchet('run-publish',ns,k,publish::text)->>'value'='published';
  ASSERT public.ratchet('run-publish',ns,k,publish::text)->>'value'='stale';
  ASSERT public.ratchet('run-pending',ns,k,'')->>'value'='';
  row_data := (public.ratchet('get',ns,'jobs','')->>'value')::jsonb;
  ASSERT row_data @> record AND row_data->>'status'='success' AND row_data->>'scheduledFor'='4';
  ASSERT (public.ratchet('get',ns,'sessions/job-'||k,'')->>'value')::jsonb->>'content'=record->>'result';
  ASSERT public.ratchet('get',peer,'jobs','')->>'value'='';

  -- A previous token cannot stamp a new manual run with stale results.
  manual := (public.ratchet('run-reserve',ns,k,request::text)->>'value')::jsonb;
  ASSERT manual->>'runId' <> claim->>'runId' AND manual->>'scheduledFor'='0';
  ASSERT public.ratchet('get',ns,'jobs/'||k,'')->>'value'=current_job;
  ASSERT public.ratchet('run-record',ns,k,record::text)->>'value'='stale';
  ASSERT public.ratchet('run-publish',ns,k,publish::text)->>'value'='stale';
  publish := jsonb_build_object('runId',manual->>'runId','phase','reserved','recovered',true);
  PERFORM public.ratchet('delete-chat',ns,'job-'||k,'');
  ASSERT public.ratchet('run-publish',ns,k,publish::text)->>'value'='published';
  ASSERT public.ratchet('get',ns,'sessions/job-'||k,'')->>'value'='';
  ASSERT public.ratchet('get',ns,'titles/job-'||k,'')->>'value'='';
  row_data := split_part(public.ratchet('get',ns,'jobs','')->>'value',chr(10),2)::jsonb;
  ASSERT row_data @> '{"ok":false,"status":"unknown","recovered":true,"scheduledFor":0}';
  ASSERT (public.ratchet('run-pending',peer,k,'')->>'value')::jsonb=sibling;
END $$;
ROLLBACK;
