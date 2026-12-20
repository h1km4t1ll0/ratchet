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
  removal jsonb;
  marker text;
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
  removal := (public.ratchet('tool-impact',ns,tool,'')->>'value')::jsonb;
  ASSERT removal=jsonb_build_object('id',tool,'generation',generation,'reports','');
  marker := (public.ratchet('chat-tool',ns,tool,'')->>'value')::jsonb->>'receipt';
  ASSERT (public.ratchet('report-tool',ns,tool,'')->>'value')::jsonb->>'receipt'=marker;
  ASSERT marker=encode(sha256(convert_to(generation,'UTF8')),'hex');
  ASSERT (public.ratchet('chat-tool',ns,tool,'')->>'value')::jsonb=jsonb_build_object('record',source,'receipt',marker);
  ASSERT (public.ratchet('receipt-impact',ns,tool,marker)->>'value')::jsonb=removal;
  ASSERT public.ratchet('receipt-impact',ns,tool,'')->>'value'='';
  ASSERT public.ratchet('receipt-impact',peer,tool,marker)->>'value'='';
  ASSERT public.ratchet('receipt-impact',ns,'missing',marker)->>'value'='';
  ASSERT public.ratchet('remove-tool',peer,tool,removal::text)->>'value'='changed';
  ASSERT public.ratchet('remove-tool',ns,'missing',removal::text)->>'value'='changed';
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
  -- A preview does not grant execution. The paused report still does.
  ASSERT public.ratchet('remove-tool',ns,tool,removal::text)->>'value'='changed';
  BEGIN
    PERFORM public.ratchet('delete',ns,'custom/'||tool,'');
    ASSERT false, 'unreviewed delete accepted';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM='A reviewed removal is required';
  END;
  removal := (public.ratchet('tool-impact',ns,tool,'')->>'value')::jsonb;
  ASSERT removal=jsonb_build_object('id',tool,'generation',generation,'reports',task);
  BEGIN
    ASSERT public.ratchet('remove-tool',ns,tool,removal::text)->>'value'='removed';
    ASSERT public.ratchet('get',ns,'custom/'||tool,'')->>'value'='';
    RAISE EXCEPTION 'rollback' USING ERRCODE='P0098';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;
  ASSERT public.ratchet('get',ns,'custom/'||tool,'')->>'value'=source;
  ASSERT (public.ratchet('get',ns,'report-bound/'||task,'')->>'value')::jsonb=plan-'result';
  ASSERT (public.ratchet('report-review',ns,ticket,'')->>'value')::jsonb=plan;
  ASSERT public.ratchet('remove-tool',ns,tool,removal::text)->>'value'='removed';
  ASSERT public.ratchet('remove-tool',ns,tool,removal::text)->>'value'='changed';
  ASSERT public.ratchet('report-review',ns,ticket,'')->>'value'='';
  ASSERT public.ratchet('get',ns,'report-bound/'||task,'')->>'value'='';
  job := (public.ratchet('get',ns,'jobs/'||task,'')->>'value')::jsonb;
  ASSERT job @> '{"paused":true,"next":0,"revoked":true}';
  ASSERT public.ratchet('get',peer,'custom/'||tool,'')->>'value'=source;
  PERFORM public.ratchet('put',ns,'custom/'||tool,source);
  ASSERT (public.ratchet('report-tool',ns,tool,'')->>'value')::jsonb->>'generation'<>generation;
  ASSERT public.ratchet('receipt-impact',ns,tool,marker)->>'value'='';
  ASSERT (public.ratchet('chat-tool',ns,tool,'')->>'value')::jsonb->>'receipt'<>marker;
  ASSERT public.ratchet('report-enable',ns,ticket,activate::text)->>'value'='';
  ASSERT public.ratchet('report-clock',ns,task,'{"next":600,"paused":false}')->>'value'='changed';
  ticket := public.ratchet('report-preview',ns,tool,plan::text)->>'value';
  ASSERT ticket='';
  ASSERT public.ratchet('report-enable',ns,ticket,activate::text)->>'value'='';
  ASSERT public.ratchet('report-preview',peer,tool,plan::text)->>'value'='';
  ASSERT public.ratchet('report-preview',ns,'missing',plan::text)->>'value'='';
END $$;
RESET ROLE;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text;
  plan jsonb;
BEGIN
  ASSERT public.ratchet('report-preview',ns,'demo','{}')->>'value'='';
  PERFORM public.ratchet('put',ns,'custom/demo','stored');
  plan := jsonb_build_object('tool','demo','sourceKind','input','input','1','minutes','60',
    'proof',repeat('c',64),'result','2',
    'generation',(public.ratchet('report-tool',ns,'demo','')->>'value')::jsonb->>'generation');
  ticket := public.ratchet('report-preview',ns,'demo',plan::text)->>'value';
  ASSERT ticket ~ '^[0-9a-f]{32}$';
  ASSERT (public.ratchet('report-review',ns,ticket,'')->>'value')::jsonb=plan;
  UPDATE ratchet_private.objects SET updated_at=clock_timestamp()-interval '16 minutes'
    WHERE space=ns AND key='report-review/'||ticket;
  ASSERT public.ratchet('report-review',ns,ticket,'')->>'value'='';
  ASSERT public.ratchet('report-enable',ns,ticket,'{}')->>'value'='';
END $$;
ROLLBACK;
