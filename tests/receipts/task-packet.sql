-- Replay the actual Rattle request that lost its acknowledgement in
-- task_parallel.py. Keep transport bytes as data, outside SQL source.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE TEMP TABLE packet (snapshot text, revision text, payload text);
\copy packet FROM PSTDIN
GRANT SELECT ON packet TO ratchet_api;
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  prior text; expected text; batch text; replacement text; transcript text;
BEGIN
  SELECT convert_from(decode(snapshot,'hex'),'UTF8'),revision,convert_from(decode(payload,'hex'),'UTF8')
    INTO STRICT prior,expected,batch FROM packet;
  replacement := split_part(batch,chr(10),1);
  transcript := substr(batch,length(replacement)+2);
  ASSERT prior::jsonb->>'revision'=expected;
  ASSERT prior::jsonb->>'staged'='3' AND jsonb_array_length(prior::jsonb->'held'->'trace')=2;
  ASSERT replacement::jsonb->>'completed'='3' AND NOT replacement::jsonb ? 'held';
  ASSERT public.ratchet('task-write',ns,'',prior)->>'value'='saved';
  ASSERT public.ratchet('task-publish',ns,expected,batch)->>'value'='saved';
  ASSERT public.ratchet('task-publish',ns,expected,batch)->>'value'='stale';
  ASSERT public.ratchet('get',ns,'task','')->>'value'=replacement;
  ASSERT public.ratchet('get',ns,'sessions/notes','')->>'value'=transcript;
END $$;
ROLLBACK;
