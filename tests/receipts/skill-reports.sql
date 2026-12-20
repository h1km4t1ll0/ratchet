-- An instruction edit and the loss of its grants are one transaction.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  peer text := ns||':team';
  tool text := 'hours_to_minutes';
  skill text := 'shift';
  body text := 'Convert the hours in Shift.txt to minutes';
  revision text;
  plan jsonb;
  approval jsonb;
  ticket text;
  review text;
  job text;
  state jsonb;
BEGIN
  PERFORM public.ratchet('put',ns,'custom/'||tool,'stored');
  PERFORM public.ratchet('put',ns,'skills/'||skill,body);
  PERFORM public.ratchet('put',peer,'skills/'||skill,body);
  revision := (public.ratchet('report-skill',ns,skill,'')->>'value')::jsonb->>'generation';
  ASSERT revision ~ '^[0-9a-f]{32}$';
  ASSERT (public.ratchet('report-skill',peer,skill,'')->>'value')::jsonb->>'generation'<>revision;
  plan := jsonb_build_object('tool',tool,'proof',repeat('3',64),'sourceKind','skill','minutes','15',
    'input',skill,'result','120 minutes','skillVersion',revision,
    'generation',(public.ratchet('report-tool',ns,tool,'')->>'value')::jsonb->>'generation');
  approval := jsonb_build_object('review',plan,'next',500);
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  review := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  ASSERT public.ratchet('skill-reports',ns,skill,'')->>'value'='';
  job := public.ratchet('report-enable',ns,ticket,approval::text)->>'value';
  ASSERT job='local-'||ticket;
  ASSERT public.ratchet('skill-reports',ns,skill,'')->>'value'=job;
  ASSERT public.ratchet('skill-reports',peer,skill,'')->>'value'='';
  ASSERT public.ratchet('skill-reports',ns,'other','')->>'value'='';
  ASSERT (public.ratchet('get',ns,'report-bound/'||job,'')->>'value')::jsonb=plan-'result';
  PERFORM public.ratchet('put',peer,'skills/'||skill,'edited elsewhere');
  PERFORM public.ratchet('put',ns,'skills/'||skill,body);
  ASSERT (public.ratchet('report-skill',ns,skill,'')->>'value')::jsonb->>'generation'=revision;
  BEGIN
    PERFORM public.ratchet('put',ns,'skills/'||skill,'another instruction');
    ASSERT public.ratchet('get',ns,'report-bound/'||job,'')->>'value'='';
    ASSERT public.ratchet('report-review',ns,review,'')->>'value'='';
    RAISE EXCEPTION 'rollback' USING ERRCODE='P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  ASSERT (public.ratchet('report-review',ns,review,'')->>'value')::jsonb=plan;
  ASSERT (public.ratchet('get',ns,'jobs/'||job,'')->>'value')::jsonb->>'next'='500';
  PERFORM public.ratchet('put',ns,'skills/'||skill,'another instruction');
  PERFORM public.ratchet('put',ns,'skills/'||skill,body);
  state := (public.ratchet('get',ns,'jobs/'||job,'')->>'value')::jsonb;
  ASSERT public.ratchet('skill-reports',ns,skill,'')->>'value'='';
  ASSERT state->>'revoked'='true' AND state->>'paused'='true' AND state->>'next'='0';
  ASSERT public.ratchet('get',ns,'report-bound/'||job,'')->>'value'='';
  ASSERT public.ratchet('report-review',ns,review,'')->>'value'='';
  ASSERT public.ratchet('report-clock',ns,job,'{"paused":false,"next":55}')->>'value'='changed';
  -- A delayed preview for the old version cannot activate after a revert.
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  ASSERT ticket='';
  ASSERT public.ratchet('report-enable',ns,ticket,approval::text)->>'value'='';
  plan := jsonb_set(plan,'{skillVersion}',(public.ratchet('report-skill',ns,skill,'')->>'value')::jsonb->'generation');
  ASSERT plan->>'skillVersion'<>revision;
  approval := jsonb_build_object('review',plan,'next',500);
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  ASSERT public.ratchet('skill-reports',ns,skill,'')->>'value'='';
  job := public.ratchet('report-enable',ns,ticket,approval::text)->>'value';
  ASSERT job='local-'||ticket;
  ASSERT public.ratchet('skill-reports',ns,skill,'')->>'value'=job;
  ASSERT public.ratchet('skill-reports',peer,skill,'')->>'value'='';
  ASSERT public.ratchet('skill-reports',ns,'other','')->>'value'='';
  PERFORM public.ratchet('delete',ns,'skills/'||skill,'');
  ASSERT public.ratchet('get',ns,'report-bound/'||job,'')->>'value'='';
  ASSERT (public.ratchet('get',ns,'jobs/'||job,'')->>'value')::jsonb->>'revoked'='true';
  ASSERT public.ratchet('skill-reports',ns,skill,'')->>'value'='';
  ASSERT public.ratchet('get',peer,'skills/'||skill,'')->>'value'='edited elsewhere';
END $$;
ROLLBACK;
