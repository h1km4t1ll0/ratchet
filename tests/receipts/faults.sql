-- Only for the disposable database created and checked by run.sh.
CREATE TABLE public.receipt_test(mode text);
INSERT INTO public.receipt_test VALUES ('publish');
CREATE TABLE public.scan_test(key text);
CREATE SEQUENCE public.publication_attempts;
CREATE FUNCTION public.interrupt_test() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='objects' AND starts_with(NEW.key,'snapshot/') THEN
    INSERT INTO public.scan_test VALUES(NEW.key);
  ELSIF TG_TABLE_NAME='objects' AND starts_with(NEW.key,'pending-runs/')
      AND (SELECT mode FROM public.receipt_test)='record' THEN
    IF NEW.value::jsonb->>'phase'='recorded' THEN RAISE EXCEPTION 'Interrupted outcome'; END IF;
  ELSIF TG_TABLE_NAME='events' AND NEW.key='jobs'
      AND (SELECT mode FROM public.receipt_test)='publish' THEN
    -- Fail after the chat insert, inside the same transaction.
    IF NOT EXISTS (SELECT FROM ratchet_private.events WHERE space=NEW.space AND key='sessions/job-'||(NEW.value::jsonb->>'id')
        AND value::jsonb->>'runId'=NEW.value::jsonb->>'runId') THEN
      RAISE EXCEPTION 'Missing chat event';
    END IF;
    PERFORM nextval('public.publication_attempts');
    RAISE EXCEPTION 'Interrupted publication';
  END IF;
  RETURN NEW;
END $$;
-- An upsert can fire two BEFORE hooks. Count only the committed row change.
CREATE TRIGGER measure_scan AFTER INSERT OR UPDATE ON ratchet_private.objects
  FOR EACH ROW EXECUTE FUNCTION public.interrupt_test();
CREATE TRIGGER prevent_report BEFORE INSERT ON ratchet_private.events
  FOR EACH ROW EXECUTE FUNCTION public.interrupt_test();
