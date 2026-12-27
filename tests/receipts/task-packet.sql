-- Replay the actual Rattle requests captured in task_parallel.py and
-- task_review.py. Keep transport bytes as data, outside SQL source.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE TEMP TABLE packet (snapshot text, revision text, payload text);
\copy packet FROM PSTDIN
GRANT SELECT ON packet TO ratchet_api;
SET LOCAL ROLE ratchet_api;
DO $$
DECLARE
  ns text; operation text; seen text[] := '{}';
  prior text; expected text; batch text; replacement text; transcript text;
BEGIN
  FOR prior,expected,batch IN
    SELECT convert_from(decode(snapshot,'hex'),'UTF8'),revision,convert_from(decode(payload,'hex'),'UTF8')
      FROM packet
  LOOP
    ns := 'test_' || replace(gen_random_uuid()::text,'-','');
    replacement := split_part(batch,chr(10),1);
    transcript := substr(batch,length(replacement)+2);
    ASSERT prior::jsonb->>'revision'=expected;
    ASSERT jsonb_array_length(prior::jsonb->'phaseUsage')=(prior::jsonb->>'phases')::int;
    ASSERT prior::jsonb->'phaseUsage'=replacement::jsonb->'phaseUsage';
    IF prior::jsonb ? 'held' THEN
      operation := 'task-publish';
      ASSERT prior::jsonb->>'staged'='3' AND jsonb_array_length(prior::jsonb->'held'->'trace')=2;
      ASSERT replacement::jsonb->>'completed'='3' AND NOT replacement::jsonb ? 'held';
    ELSE
      operation := 'task-finish';
      ASSERT prior::jsonb @> '{"reviewState":"approved","repairs":1}';
      ASSERT replacement::jsonb->>'status'='completed' AND NOT replacement::jsonb ? 'reviewDraft';
    END IF;
    seen := array_append(seen,operation);
    ASSERT public.ratchet('task-write',ns,'',prior)->>'value'='saved';
    ASSERT public.ratchet(operation,ns,expected,batch)->>'value'='saved';
    ASSERT public.ratchet(operation,ns,expected,batch)->>'value'='stale';
    ASSERT public.ratchet('get',ns,'task','')->>'value'=replacement;
    ASSERT public.ratchet('get',ns,'sessions/'||(prior::jsonb->>'id'),'')->>'value'=transcript;
  END LOOP;
  ASSERT cardinality(seen)=2 AND seen @> ARRAY['task-publish','task-finish'];
END $$;
ROLLBACK;
