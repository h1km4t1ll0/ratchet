-- Conditional actions must be consumed by the claim, even before delivery.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  peer text := ns || ':team';
  k text := 'weekly';
  job text := jsonb_build_object('id',k,'title','Inventory','prompt','private','next',4)::text;
  request jsonb := jsonb_build_object('source',job,'time',5,'scheduledFor',0,'next',4);
  guard text;
  fresh text;
  other text;
  claim jsonb;
BEGIN
  PERFORM public.ratchet('put',ns,'jobs/'||k,job);
  PERFORM public.ratchet('put',peer,'jobs/'||k,job);
  guard := (public.ratchet('run-guards',ns,'','')->>'value')::jsonb->>k;
  other := (public.ratchet('run-guards',peer,'','')->>'value')::jsonb->>k;
  ASSERT guard ~ '^[0-9a-f]{32}$' AND other <> guard;
  request := request || jsonb_build_object('guard',guard);
  ASSERT public.ratchet('run-reserve',peer,k,request::text)->>'value'='changed';
  ASSERT public.ratchet('run-pending',peer,k,'')->>'value'='';
  ASSERT (public.ratchet('run-guards',peer,'','')->>'value')::jsonb->>k=other;

  -- Replacing even an identical definition invalidates the displayed card.
  PERFORM public.ratchet('put',ns,'jobs/'||k,job);
  ASSERT public.ratchet('run-reserve',ns,k,request::text)->>'value'='changed';
  fresh := (public.ratchet('run-guards',ns,'','')->>'value')::jsonb->>k;
  ASSERT fresh <> guard;
  request := request || jsonb_build_object('guard',fresh);
  BEGIN
    claim := (public.ratchet('run-reserve',ns,k,request::text)->>'value')::jsonb;
    ASSERT claim->>'guard'=fresh;
    RAISE EXCEPTION 'rollback' USING ERRCODE = 'P0099';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;
  ASSERT (public.ratchet('run-guards',ns,'','')->>'value')::jsonb->>k=fresh;
  ASSERT public.ratchet('run-pending',ns,k,'')->>'value'='';
  claim := (public.ratchet('run-reserve',ns,k,request::text)->>'value')::jsonb;
  ASSERT claim->>'guard'=fresh;
  ASSERT public.ratchet('get',ns,'jobs/'||k,'')->>'value'=job;
  ASSERT public.ratchet('run-reserve',ns,k,request::text)->>'value'='changed';
  ASSERT NOT ((public.ratchet('run-pending',ns,k,'')->>'value')::jsonb ? 'guard');
  ASSERT (public.ratchet('run-guards',ns,'','')->>'value')::jsonb->>k<>fresh;

  PERFORM public.ratchet('run-reserve',peer,k,
    (request-'guard'||jsonb_build_object('scheduledFor',4,'next',12))::text);
  ASSERT (public.ratchet('run-guards',peer,'','')->>'value')::jsonb->>k<>other;
END $$;
ROLLBACK;
