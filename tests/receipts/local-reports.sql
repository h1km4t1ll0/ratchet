-- The database owns preview expiry, generation identity and atomic activation.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  peer text := ns||':team';
  tool text := 'local_math';
  source text := 'private code';
  generation text;
  plan jsonb;
  activate jsonb;
  ticket text;
  task text;
  job jsonb;
BEGIN
  PERFORM public.ratchet('put',ns,'custom/'||tool,source);
  PERFORM public.ratchet('put',peer,'custom/'||tool,source);
  generation := (public.ratchet('report-tool',ns,tool,'')->>'value')::jsonb->>'generation';
  ASSERT generation ~ '^[0-9a-f]{32}$';
  ASSERT (public.ratchet('report-tool',peer,tool,'')->>'value')::jsonb->>'generation'<>generation;
  plan := jsonb_build_object('generation',generation,'tool',tool,'proof',repeat('c',64),'sourceKind','file',
    'minutes','20','input','private.txt','result','7');
  activate := jsonb_build_object('review',plan,'next',500);
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  ASSERT (public.ratchet('report-review',ns,ticket,'')->>'value')::jsonb=plan;
  ASSERT public.ratchet('report-review',peer,ticket,'')->>'value'='';
  ASSERT public.ratchet('report-enable',peer,ticket,activate::text)->>'value'='';
  ASSERT public.ratchet('report-enable',ns,ticket,jsonb_set(activate,'{review,input}','"other.txt"')::text)->>'value'='';
  ASSERT public.ratchet('list',ns,'jobs/','')->>'value'='';
  BEGIN
    task := public.ratchet('report-enable',ns,ticket,activate::text)->>'value';
    ASSERT task='local-'||ticket;
    RAISE EXCEPTION 'rollback' USING ERRCODE='P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  ASSERT public.ratchet('list',ns,'jobs/','')->>'value'='';
  ASSERT public.ratchet('list',ns,'report-bound/','')->>'value'='';
  task := public.ratchet('report-enable',ns,ticket,activate::text)->>'value';
  ASSERT task='local-'||ticket;
  ASSERT public.ratchet('report-enable',ns,ticket,activate::text)->>'value'='';
  ASSERT public.ratchet('report-review',ns,ticket,'')->>'value'='';
  ASSERT (public.ratchet('get',ns,'report-bound/'||task,'')->>'value')::jsonb=plan-'result';
  job := (public.ratchet('get',ns,'jobs/'||task,'')->>'value')::jsonb;
  ASSERT job->>'executable'=repeat('c',64) AND job->>'localTool'=tool;
  ASSERT NOT job ?| array['input','generation','result','script'];
  ASSERT public.ratchet('report-clock',ns,task,'{"next":0,"paused":false}')->>'value'='changed';
  ASSERT public.ratchet('report-clock',ns,task,'{"next":0,"paused":true}')->>'value'='updated';
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  PERFORM public.ratchet('delete',ns,'custom/'||tool,'');
  ASSERT public.ratchet('report-review',ns,ticket,'')->>'value'='';
  ASSERT public.ratchet('get',ns,'report-bound/'||task,'')->>'value'='';
  job := (public.ratchet('get',ns,'jobs/'||task,'')->>'value')::jsonb;
  ASSERT job @> '{"paused":true,"next":0,"revoked":true}';
  ASSERT public.ratchet('get',peer,'custom/'||tool,'')->>'value'=source;
  PERFORM public.ratchet('put',ns,'custom/'||tool,source);
  ASSERT (public.ratchet('report-tool',ns,tool,'')->>'value')::jsonb->>'generation'<>generation;
  ASSERT public.ratchet('report-enable',ns,ticket,activate::text)->>'value'='';
  ASSERT public.ratchet('report-clock',ns,task,'{"next":600,"paused":false}')->>'value'='changed';
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  ASSERT public.ratchet('report-enable',ns,ticket,activate::text)->>'value'='';
END $$;
RESET ROLE;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text;
BEGIN
  ticket := public.ratchet('report-preview',ns,'demo','{}')->>'value';
  UPDATE ratchet_private.objects SET updated_at=clock_timestamp()-interval '16 minutes'
    WHERE space=ns AND key='report-review/'||ticket;
  ASSERT public.ratchet('report-review',ns,ticket,'')->>'value'='';
  ASSERT public.ratchet('report-enable',ns,ticket,'{}')->>'value'='';
END $$;
ROLLBACK;
