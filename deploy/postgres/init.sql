-- The REST role has access to the RPC only, never to the tables.
CREATE SCHEMA IF NOT EXISTS ratchet_private;
CREATE TABLE IF NOT EXISTS ratchet_private.objects (
    space text NOT NULL, key text NOT NULL, value text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (space, key)
);
-- Keep the displayed job revision separate and rotate it even on a manual claim.
ALTER TABLE ratchet_private.objects ADD COLUMN IF NOT EXISTS run_guard uuid;
UPDATE ratchet_private.objects SET run_guard=gen_random_uuid()
  WHERE run_guard IS NULL AND (starts_with(key,'jobs/') OR starts_with(key,'custom/') OR starts_with(key,'skills/'));
CREATE TABLE IF NOT EXISTS ratchet_private.events (
    space text NOT NULL, key text NOT NULL,
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    value text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS event_stream ON ratchet_private.events(space, key, seq DESC);
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
CREATE TABLE IF NOT EXISTS ratchet_private.accounts (
  installation text NOT NULL, tenant text NOT NULL, username text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','operator','viewer')),
  passhash text NOT NULL, failures int NOT NULL DEFAULT 0, blocked_until timestamptz,
  PRIMARY KEY (installation, tenant, username)
);
CREATE TABLE IF NOT EXISTS ratchet_private.sessions (
  hash bytea PRIMARY KEY, installation text NOT NULL, tenant text NOT NULL,
  username text NOT NULL, expires timestamptz NOT NULL,
  FOREIGN KEY(installation,tenant,username) REFERENCES ratchet_private.accounts ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ratchet_private.audit (
  at timestamptz DEFAULT now(), installation text, tenant text, actor text, action text, target text
);
\ir personal.psql
\ir scout.psql
\ir inbox.psql
\ir mail.psql
\ir agenda.psql
\ir interests.psql
\ir agenda_worker.psql
CREATE OR REPLACE FUNCTION ratchet_private.auth(ns text, ticket text, data jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ratchet_private AS $$
DECLARE
  cmd text := data->>'op';
  team text := coalesce(data->>'tenant','default');
  usr text := lower(trim(data->>'username')); pass text := data->>'password';
  level text := data->>'role'; tok text;
  acc accounts%ROWTYPE; out_data jsonb;
  valid_names bool; valid_password bool; first_run bool;
BEGIN
  valid_names := coalesce(usr ~ '^[a-z0-9_-]{2,40}$' AND team ~ '^[a-z0-9_-]{1,32}$',false);
  valid_password := coalesce(length(pass)>=12 AND octet_length(pass)<=72,false);
  IF cmd='bootstrap' THEN PERFORM pg_advisory_xact_lock(hashtext(ns)); END IF;
  first_run := NOT EXISTS (SELECT 1 FROM accounts WHERE installation=ns);
  IF cmd='bootstrap' THEN
    IF NOT first_run OR NOT valid_names OR NOT valid_password OR team<>'default' THEN
      RETURN '{"error":"Use a Latin-script username and a password of at least 12 characters and no more than 72 bytes."}';
    END IF;
    INSERT INTO accounts(installation,tenant,username,role,passhash)
      VALUES(ns,team,usr,'admin',public.crypt(pass,public.gen_salt('bf',12)));
  END IF;
  IF cmd IN ('bootstrap','login') THEN
    SELECT * INTO acc FROM accounts WHERE installation=ns AND tenant=team AND username=usr FOR UPDATE;
    IF NOT FOUND OR NOT valid_password OR acc.blocked_until>now() THEN
      RETURN '{"error":"Check your login details or try again in five minutes"}';
    END IF;
    IF public.crypt(pass,acc.passhash)<>acc.passhash THEN
      INSERT INTO audit VALUES(now(),ns,team,usr,
        CASE WHEN acc.failures>=5 THEN 'locked' ELSE 'loginFailed' END,'');
      UPDATE accounts SET failures=(failures+1)%6,
        blocked_until=CASE WHEN failures>=5 THEN now()+interval '5 minutes' END
        WHERE installation=ns AND tenant=team AND username=usr;
      RETURN '{"error":"Check your login details or try again in five minutes"}';
    END IF;
    UPDATE accounts SET failures=0,blocked_until=NULL WHERE installation=ns AND tenant=team AND username=usr;
    tok := encode(public.gen_random_bytes(32),'hex');
    DELETE FROM sessions WHERE expires<=now();
    INSERT INTO sessions VALUES(public.digest(tok,'sha256'),ns,team,usr,now()+interval '12 hours');
    INSERT INTO audit VALUES(now(),ns,team,usr,cmd,'');
    RETURN jsonb_build_object('cookie',tok)::text;
  END IF;
  SELECT a.* INTO acc FROM accounts a JOIN sessions s USING(installation,tenant,username)
    WHERE s.hash=public.digest(ticket,'sha256') AND s.expires>now() AND s.installation=ns;
  IF NOT FOUND THEN RETURN jsonb_build_object('authenticated',false,'setup',first_run)::text; END IF;
  IF cmd='personal' THEN RETURN ratchet_private.personal(acc,public.digest(ticket,'sha256'),data); END IF;
  IF cmd='radar' THEN RETURN ratchet_private.radar_access(ns,ticket,data,false); END IF;
  IF cmd='logout' THEN
    DELETE FROM sessions WHERE hash=public.digest(ticket,'sha256');
    INSERT INTO audit VALUES(now(),ns,acc.tenant,acc.username,cmd,'');
    RETURN '{"logout":true}';
  END IF;
  IF cmd='password' THEN
    IF NOT valid_password OR data->>'current' IS NULL OR public.crypt(data->>'current',acc.passhash)<>acc.passhash THEN
      RETURN '{"error":"Check your current and new passwords"}';
    END IF;
    UPDATE accounts SET passhash=public.crypt(pass,public.gen_salt('bf',12))
      WHERE installation=ns AND tenant=acc.tenant AND username=acc.username;
    DELETE FROM sessions WHERE installation=ns AND tenant=acc.tenant AND username=acc.username;
    INSERT INTO audit VALUES(now(),ns,acc.tenant,acc.username,cmd,'');
    RETURN '{"logout":true}';
  END IF;
  IF cmd='me' THEN
    RETURN jsonb_build_object('authenticated',true,'username',acc.username,'tenant',acc.tenant,
      'role',acc.role,'radarEnabled',acc.radar_enabled,'inboxAvailable',true,'agendaAvailable',true,
      'agendaRevision',coalesce((SELECT a.revision::text FROM agenda_state a WHERE a.installation=ns
        AND a.tenant=acc.tenant AND a.username=acc.username AND a.semantic),''))::text;
  END IF;
  IF acc.role<>'admin' THEN RETURN '{"error":"Administrator privileges required"}'; END IF;
  IF cmd='members' THEN
    SELECT jsonb_agg(jsonb_build_object('username',a.username,'role',a.role,'sessions',
        (SELECT count(*) FROM sessions s WHERE s.installation=ns AND s.tenant=acc.tenant
            AND s.username=a.username AND s.expires>now())) ORDER BY a.username) INTO out_data
      FROM accounts a WHERE a.installation=ns AND a.tenant=acc.tenant;
    RETURN jsonb_build_object('members',out_data,'audit',(SELECT jsonb_agg(row_to_json(log)) FROM
     (SELECT at,actor,action,target FROM audit WHERE installation=ns AND tenant=acc.tenant ORDER BY at DESC LIMIT 25) log))::text;
  END IF;
  -- Serialize membership changes and recheck privileges after taking the lock.
  PERFORM pg_advisory_xact_lock(hashtext(ns));
  IF NOT EXISTS (SELECT 1 FROM sessions s JOIN accounts a USING(installation,tenant,username)
      WHERE s.hash=public.digest(ticket,'sha256') AND s.expires>now()
        AND s.installation=ns AND a.role='admin') THEN RETURN '{"error":"AUTH"}'; END IF;
  IF cmd='createTenant' AND acc.tenant='default' AND team<>'default' AND valid_names AND valid_password THEN
    IF EXISTS(SELECT 1 FROM accounts WHERE installation=ns AND tenant=team) THEN RETURN '{"error":"Name is already taken"}'; END IF;
    INSERT INTO accounts(installation,tenant,username,role,passhash)
      VALUES(ns,team,usr,'admin',public.crypt(pass,public.gen_salt('bf',12)));
  ELSIF cmd='addMember' AND valid_names AND valid_password AND level IN ('operator','viewer','admin') THEN
    INSERT INTO accounts(installation,tenant,username,role,passhash)
      VALUES(ns,acc.tenant,usr,level,public.crypt(pass,public.gen_salt('bf',12))) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN '{"error":"User already exists"}'; END IF;
  ELSIF cmd IN ('changeRole','revokeSessions') AND usr<>acc.username THEN
    IF cmd='changeRole' THEN
      IF level IS NULL OR level NOT IN ('operator','viewer','admin') THEN RETURN '{"error":"Unknown role"}'; END IF;
      UPDATE accounts SET role=level WHERE installation=ns AND tenant=acc.tenant AND username=usr;
      IF NOT FOUND THEN RETURN '{"error":"User not found"}'; END IF;
    ELSIF NOT EXISTS(SELECT 1 FROM accounts WHERE installation=ns AND tenant=acc.tenant AND username=usr) THEN
      RETURN '{"error":"User not found"}';
    END IF;
    DELETE FROM sessions WHERE installation=ns AND tenant=acc.tenant AND username=usr;
  ELSIF cmd='removeMember' AND usr<>acc.username THEN
    DELETE FROM accounts WHERE installation=ns AND tenant=acc.tenant AND username=usr;
    IF NOT FOUND THEN RETURN '{"error":"User not found"}'; END IF;
  ELSE RETURN '{"error":"Check the name, role, and password length"}';
  END IF;
  INSERT INTO audit VALUES(now(),ns,acc.tenant,acc.username,cmd,
    CASE WHEN cmd='createTenant' THEN team WHEN cmd IN ('changeRole','addMember') THEN usr||' → '||level ELSE usr END);
  RETURN '{"ok":true}';
END $$;
REVOKE ALL ON FUNCTION ratchet_private.auth(text,text,jsonb) FROM PUBLIC;
\ir reports.psql
-- Publish under the task-write lock. Keep the original JSON for storage.
-- Replace NUL only in comparison copies because jsonb cannot store it.
-- Protect escaped backslashes so a literal \u0000 stays distinct from NUL.
CREATE OR REPLACE FUNCTION ratchet_private.task_publish(ns text, expected text, batch text, reviewed boolean)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, ratchet_private AS $$
DECLARE
  original text; lines text[]; normalized text;
  marker text := gen_random_uuid()::text;
  prior jsonb; following jsonb; held jsonb; event jsonb;
  unchanged jsonb; report jsonb; draft text;
  -- Unicode White_Space used by the engine's trim_start before taking a checkpoint.
  whitespace text := U&' \0009\000A\000B\000C\000D\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000';
  phase_no int; last_line int; chat text; single_phase boolean;
BEGIN
  IF expected IS NULL OR expected !~ '^[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'Invalid task revision' USING ERRCODE='22023';
  END IF;
  SELECT value INTO original FROM objects WHERE space=ns AND key='task' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  normalized := replace(replace(original,E'\\\\',E'\\u005C'),E'\\u0000',marker);
  IF normalized IS NOT JSON OBJECT WITH UNIQUE KEYS THEN
    RAISE EXCEPTION 'Invalid saved task' USING ERRCODE='22023';
  END IF;
  prior := normalized::jsonb;
  IF prior->'revision' IS DISTINCT FROM to_jsonb(expected) THEN RETURN 'stale'; END IF;
  lines := string_to_array(left(batch,-1),chr(10));
  last_line := cardinality(lines);
  single_phase := reviewed AND (prior->'phases')::text='1';
  IF (right(batch,1)=chr(10) AND strpos(batch,chr(13))=0 AND last_line BETWEEN 3 AND 131
      AND prior @> '{"status":"running","active":0}' AND NOT prior ? 'partner'
      AND jsonb_typeof(prior->'id')='string' AND prior->>'id' ~ '^[A-Za-z0-9_-]{1,64}$'
      AND jsonb_typeof(prior->'runId')='string' AND prior->>'runId' ~ '^[0-9a-f]{32}$'
      AND (single_phase OR ((prior->'phases')::text ~ '^([2-9]|1[0-2])$'
        AND (prior->'completed')::text ~ '^([1-9]|1[01])$'))) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid publication task' USING ERRCODE='22023';
  END IF;
  IF single_phase THEN
    IF (prior @> '{"id":"mission","completed":0,"parallelism":1,"callLimit":4,"checkpoint":""}'
        AND NOT prior ?| ARRAY['autoResume','resumeOwner','resumeConfig','inspect','inspectConfig','reviewPath',
          'reviewPage','reviewEvidence','intervalMinutes','nextPhaseAt','outline','dependencies','evidence']
        AND jsonb_typeof(prior->'missionSource')='string' AND prior->>'missionSource' ~ '^[0-9a-f]{64}$'
        AND CASE WHEN prior ? 'missionRepair' THEN prior @> '{"missionRepair":1,"repairs":1,"callsUsed":3}'
              AND prior->'workerCalls'='[0,0,0,2,1]'::jsonb
            WHEN prior->'repairs'='0'::jsonb THEN prior @> '{"callsUsed":2}' AND prior->'workerCalls'='[0,0,0,1,1]'::jsonb
            ELSE prior @> '{"repairs":1,"callsUsed":4}' AND prior->'workerCalls'='[0,0,0,2,2]'::jsonb END
        AND prior->'phaseUsage'=jsonb_build_array(jsonb_build_object('callsUsed',prior->'callsUsed',
          'meteredCalls',prior->'meteredCalls','reportedTokens',prior->'reportedTokens'))
        AND prior->'meteredCalls'<=prior->'callsUsed'
        AND CASE WHEN (prior->'meteredCalls')::text ~ '^[0-4]$' AND (prior->'reportedTokens')::text ~ '^[0-9]{1,11}$'
            THEN (prior->>'reportedTokens')::bigint <= (prior->>'meteredCalls')::int * 4294967295 END) IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid single-phase mission' USING ERRCODE='22023';
    END IF;
    -- Seed only the comparison copy. The first approved report creates the whole plan.
    prior := prior || '{"dependencies":[[]],"evidence":[]}'::jsonb;
  END IF;
  phase_no := (prior->>'completed')::int + 1;
  IF NOT single_phase AND (jsonb_array_length(prior->'evidence')=phase_no-1
      AND prior->'evidence'-> -1=prior->'checkpoint') IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid prior evidence' USING ERRCODE='22023';
  END IF;
  IF reviewed THEN
    -- The approval and exact draft must both come from the locked record.
    IF (last_line=3 AND phase_no=(prior->>'phases')::int AND NOT prior ?| ARRAY['held','staged']
        AND prior @> '{"attempt":"","reviewState":"approved"}'
        AND (prior->'repairs')::text IN ('0','1') AND jsonb_typeof(prior->'reviewNote')='string'
        AND ltrim(prior->>'reviewNote',whitespace)<>'' AND jsonb_typeof(prior->'reviewKey')='string'
        AND prior->>'reviewKey' ~ '^[0-9a-f]{32}$' AND jsonb_typeof(prior->'reviewDraft')='string') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid final review' USING ERRCODE='22023';
    END IF;
    report := prior->'reviewDraft';
    draft := ltrim(prior->>'reviewDraft',whitespace);
    unchanged := (prior-'reviewDraft') || '{"status":"completed"}'::jsonb;
  ELSE
    held := prior->'held';
    IF (prior->'parallelism'='2'::jsonb AND phase_no < (prior->>'phases')::int
        AND prior->'staged'=to_jsonb(phase_no) AND held->'phase'=prior->'staged'
        AND (held->'first')::text ~ '^([2-9]|10)$' AND held->'first' <= prior->'completed'
        AND held->'run'=prior->'runId' AND jsonb_typeof(held->'report')='string'
        AND held->>'report'<>'' AND jsonb_array_length(held->'trace')=last_line-3) IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid staged phase' USING ERRCODE='22023';
    END IF;
    report := held->'report';
    unchanged := prior-'held'-'staged';
  END IF;
  FOR i IN 1..last_line LOOP
    normalized := replace(replace(lines[i],E'\\\\',E'\\u005C'),E'\\u0000',marker);
    IF normalized IS NOT JSON OBJECT WITH UNIQUE KEYS THEN
      RAISE EXCEPTION 'Invalid publication row' USING ERRCODE='22023';
    END IF;
    event := normalized::jsonb;
    IF i=1 THEN
      -- Publication adds one checkpoint without consuming a model attempt.
      following := event;
      IF reviewed AND (starts_with(draft,following->>'checkpoint')
          AND length(replace(following->>'checkpoint',marker,'x'))=
            least(1024,length(replace(draft,marker,'x')))
          AND following->>'revision' NOT IN (prior->>'reviewKey',prior->>'runId')) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid final checkpoint' USING ERRCODE='22023';
      END IF;
      IF (jsonb_typeof(following->'revision')='string' AND following->>'revision' ~ '^[0-9a-f]{32}$'
          AND following->>'revision'<>expected AND (following->'updated')::text ~ '^[0-9]{1,20}$'
          AND jsonb_typeof(following->'checkpoint')='string'
          AND length(replace(following->>'checkpoint',marker,'x')) BETWEEN 1 AND 1024
          AND following = unchanged || jsonb_build_object(
            'revision',following->'revision','updated',following->'updated','completed',phase_no,
            'checkpoint',following->'checkpoint',
            'evidence',(prior->'evidence') || jsonb_build_array(following->'checkpoint'))) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid publication checkpoint' USING ERRCODE='22023';
      END IF;
      CONTINUE;
    END IF;
    IF ((event->'time')::text ~ '^[0-9]{1,20}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid publication time' USING ERRCODE='22023';
    END IF;
    IF i=2 THEN
      IF event <> jsonb_build_object('role','user','time',event->'time','taskRun',prior->'runId',
          'phase',phase_no,'phases',prior->'phases',
          'content',format('Phase %s of %s',phase_no,prior->>'phases')) THEN
        RAISE EXCEPTION 'Invalid phase header' USING ERRCODE='22023';
      END IF;
    ELSIF i=last_line THEN
      IF (jsonb_typeof(event->'attempt')='string' AND event->>'attempt' ~ '^[0-9a-f]{32}$'
          AND event->>'attempt' NOT IN (expected,following->>'revision',prior->>'runId')
          AND (NOT reviewed OR event->>'attempt'<>prior->>'reviewKey')
          AND event=jsonb_build_object('role','assistant','time',event->'time',
            'taskReport',prior->'runId','attempt',event->'attempt','base',phase_no-1,
            'content',report)) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid publication answer' USING ERRCODE='22023';
      END IF;
    ELSIF (event=held->'trace'->(i-3) AND event->>'role' IN
        ('action','observation','count_receipt','export_receipt','error')
        AND jsonb_typeof(event->'content')='string' AND event-'time'-'role'-'content'='{}'::jsonb) IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid staged event' USING ERRCODE='22023';
    END IF;
  END LOOP;
  UPDATE objects SET value=lines[1],updated_at=clock_timestamp() WHERE space=ns AND key='task';
  chat := 'sessions/' || (prior->>'id');
  INSERT INTO objects(space,key,value) VALUES(ns,chat,'')
    ON CONFLICT(space,key) DO UPDATE SET updated_at=clock_timestamp();
  FOR i IN 2..last_line LOOP
    INSERT INTO events(space,key,value) VALUES(ns,chat,lines[i]||chr(10));
  END LOOP;
  RETURN 'saved';
END $$;
REVOKE ALL ON FUNCTION ratchet_private.task_publish(text,text,text,boolean) FROM PUBLIC;
CREATE OR REPLACE FUNCTION ratchet_private.task_publish(ns text, expected text, batch text)
RETURNS text LANGUAGE sql SET search_path = pg_catalog, ratchet_private AS $$
  SELECT ratchet_private.task_publish(ns,expected,batch,false)
$$;
REVOKE ALL ON FUNCTION ratchet_private.task_publish(text,text,text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.ratchet(op text, ns text, k text, v text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ratchet_private AS $$
DECLARE result text; previous_note objects%ROWTYPE; next_text text; task_record jsonb;
BEGIN
  IF ns = '' OR length(ns) > 80 OR length(k) > 160 OR octet_length(v)>2097152 THEN
    RAISE EXCEPTION 'Invalid record';
  END IF;
  IF k='task' AND op IN ('put','append','delete') THEN
    RAISE EXCEPTION 'Use task-write for task changes' USING ERRCODE='22023';
  END IF;
  CASE op
  WHEN 'auth' THEN result := ratchet_private.auth(ns,k,v::jsonb);
  WHEN 'agenda' THEN result := ratchet_private.agenda(ns,k,v::jsonb);
  WHEN 'agenda-worker' THEN result := ratchet_private.agenda_worker(ns,k,v);
  WHEN 'inbox' THEN result := ratchet_private.inbox(ns,k,v::jsonb);
  WHEN 'mail' THEN result := ratchet_private.mail(ns,k,v::jsonb);
  WHEN 'radar-history' THEN result := ratchet_private.radar_history(ns,k,v::jsonb);
  WHEN 'radar-add','radar-hint','radar-due','radar-check','radar-retry','radar-finish' THEN result := ratchet_private.radar_worker(op,ns,k,v);
  WHEN 'task-publish' THEN result := ratchet_private.task_publish(ns,k,v);
  WHEN 'task-finish' THEN result := ratchet_private.task_publish(ns,k,v,true);
  WHEN 'task-route' THEN
    -- Bind restart consent without saving the endpoint URL in the task or public status.
    result := encode(public.digest(convert_to(v,'UTF8'),'sha256'),'hex');
  WHEN 'task-write' THEN
    -- A client can disconnect while a gateway request is still in flight.
    -- Only a worker holding the current revision can replace or remove it.
    IF k IS NULL OR v IS NULL OR (k='' AND v='') OR (k<>'' AND k !~ '^[0-9a-f]{32}$') THEN
      RAISE EXCEPTION 'Invalid task write' USING ERRCODE='22023';
    END IF;
    IF v<>'' THEN
      -- jsonb cannot represent an escaped NUL in a report. Normalize only
      -- the comparison copy and retain the engine's exact checkpoint text.
      task_record := replace(v,E'\\u0000',E'\\uFFFD')::jsonb;
      IF jsonb_typeof(task_record->'revision') IS DISTINCT FROM 'string'
        OR task_record->>'revision' !~ '^[0-9a-f]{32}$' OR task_record->>'revision'=k THEN
        RAISE EXCEPTION 'Invalid task revision' USING ERRCODE='22023';
      END IF;
    END IF;
    IF k='' THEN
      INSERT INTO objects(space,key,value) VALUES(ns,'task',v) ON CONFLICT DO NOTHING;
    ELSE
      SELECT replace(value,E'\\u0000',E'\\uFFFD')::jsonb INTO task_record
        FROM objects WHERE space=ns AND key='task' FOR UPDATE;
      IF NOT FOUND OR coalesce(task_record->'revision',task_record->'runId') IS DISTINCT FROM to_jsonb(k) THEN
        RETURN jsonb_build_object('value','stale');
      END IF;
      IF v='' THEN DELETE FROM objects WHERE space=ns AND key='task';
      ELSE UPDATE objects SET value=v,updated_at=clock_timestamp() WHERE space=ns AND key='task';
      END IF;
    END IF;
    result := CASE WHEN FOUND THEN 'saved' ELSE 'stale' END;
  WHEN 'run-reserve', 'run-record', 'run-publish', 'run-pending' THEN
    result := ratchet_private.job_run(op,ns,k,CASE WHEN op='run-pending' THEN '{}'::jsonb ELSE v::jsonb END);
  WHEN 'report-tool','report-skill','report-preview','report-review','report-enable','report-clock' THEN
    result := ratchet_private.local_report(op,ns,k,v);
  WHEN 'chat-tool' THEN
    -- Read program and incarnation in a single snapshot, even during replacement.
    SELECT jsonb_build_object('record',value,
      'receipt',ratchet_private.tool_marker(replace(run_guard::text,'-','')))::text INTO result
      FROM objects WHERE space=ns AND key='custom/'||k AND run_guard IS NOT NULL;
  WHEN 'receipt-impact' THEN
    SELECT impact::text INTO result FROM ratchet_private.tool_impact(ns,k) AS impact
      WHERE ratchet_private.tool_marker(impact->>'generation')=v;
  WHEN 'tool-impact' THEN result := ratchet_private.tool_impact(ns,k)::text;
  WHEN 'remove-tool' THEN result := ratchet_private.remove_tool(ns,k,v::jsonb);
  WHEN 'skill-reports' THEN
    -- Stable identities survive timer claims and pauses. A replacement at
    -- the same interval gets a different id even if the count is unchanged.
    SELECT string_agg(substr(key,14),',' ORDER BY key COLLATE "C") INTO result
      FROM objects WHERE space=ns AND CASE WHEN starts_with(key,'report-bound/')
        THEN value::jsonb->>'sourceKind'='skill' AND value::jsonb->>'input'=k ELSE false END;
  WHEN 'run-guards' THEN
    SELECT coalesce(jsonb_object_agg(substr(key,6),replace(run_guard::text,'-','')),'{}'::jsonb)::text INTO result
      FROM objects WHERE space=ns AND starts_with(key,'jobs/') AND run_guard IS NOT NULL;
  WHEN 'session-list' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title) ORDER BY modified DESC),'[]'::jsonb)::text INTO result
      FROM (SELECT substr(o.key,10) AS id,coalesce(t.value,'') AS title,o.updated_at AS modified
          FROM objects o LEFT JOIN objects t ON t.space=o.space AND t.key='titles/'||substr(o.key,10)
          WHERE o.space=ns AND starts_with(o.key,'sessions/') ORDER BY o.updated_at DESC LIMIT 512) chats;
  WHEN 'tenants' THEN
    SELECT string_agg(DISTINCT tenant,chr(10)) INTO result FROM accounts WHERE installation=ns;
  WHEN 'evaluation' THEN
    IF v::jsonb->>'state'<>'' THEN
      INSERT INTO objects(space,key,value) VALUES(ns,'policy',v::jsonb->>'state')
        ON CONFLICT(space,key) DO UPDATE SET value=excluded.value,updated_at=clock_timestamp();
    END IF;
    INSERT INTO objects(space,key,value) VALUES(ns,'evaluations','') ON CONFLICT DO NOTHING;
    INSERT INTO events(space,key,value) VALUES(ns,'evaluations',(v::jsonb->>'event')||chr(10));
  WHEN 'stats' THEN
    SELECT jsonb_build_object(
      'usage',(SELECT jsonb_build_object('count',count(*),'tokens',sum((metric->>'tokens')::numeric),
         'latency',round(avg((metric->>'elapsed')::numeric)),'failed',count(*) FILTER(WHERE metric->>'ok'='false'))
        FROM (SELECT value::jsonb metric FROM events WHERE space=ns AND key='usage') calls),
      'runs',count(*) FILTER(WHERE e->>'role'='user'),
      'replies',count(*) FILTER(WHERE e->>'role'='assistant'),
      'errors',count(*) FILTER(WHERE e->>'role'='error'),
      'tools',count(*) FILTER(WHERE e->>'role'='action'),
      'days',(SELECT jsonb_agg(jsonb_build_object('day',d::date,'runs',n) ORDER BY d) FROM
        (SELECT d,count(ev.seq) AS n FROM generate_series(current_date-13,current_date,interval '1 day') d
         LEFT JOIN events ev ON ev.space=ns AND ev.key LIKE 'sessions/%' AND ev.created_at::date=d::date
         AND ev.value::jsonb->>'role'='user' GROUP BY d) dates),
      'top',(SELECT jsonb_agg(row_to_json(top)) FROM
        (SELECT (value::jsonb->>'content')::jsonb->>'tool' AS tool,count(*) AS n FROM events
          WHERE space=ns AND key LIKE 'sessions/%' AND value::jsonb->>'role'='action'
          GROUP BY 1 ORDER BY 2 DESC LIMIT 10) top)
    )::text INTO result FROM (SELECT value::jsonb AS e FROM events WHERE space=ns AND key LIKE 'sessions/%') all_events;
  WHEN 'save-settings' THEN
    IF length(v::jsonb->>'key')<32 THEN RAISE EXCEPTION 'Missing encryption key'; END IF;
    INSERT INTO objects(space,key,value) VALUES(ns,'settings','enc:' ||
      encode(public.pgp_sym_encrypt(v::jsonb->>'data',v::jsonb->>'key','cipher-algo=aes256'),'base64'))
      ON CONFLICT(space,key) DO UPDATE SET value=excluded.value,updated_at=clock_timestamp();
  WHEN 'load-settings' THEN
    SELECT CASE WHEN starts_with(value,'enc:') THEN public.pgp_sym_decrypt(decode(substr(value,5),'base64'),v)
      ELSE value END INTO result FROM objects WHERE space=ns AND key='settings';
  WHEN 'health' THEN result := 'postgresql';
  WHEN 'memory-state' THEN
    SELECT jsonb_build_object('text',value,'revision',updated_at::text)::text INTO result
      FROM objects WHERE space=ns AND key='memory';
    result := coalesce(result,'{"text":"","revision":"new"}');
  WHEN 'memory-history' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',seq::text,'time',floor(extract(epoch FROM created_at)*1000)::bigint,
      'text',value) ORDER BY seq DESC),'[]'::jsonb)::text INTO result
      FROM events WHERE space=ns AND key='memory-history';
  WHEN 'put', 'memory-save', 'memory-restore' THEN
    IF op <> 'put' OR k='memory' THEN
      -- A snapshot and its replacement commit together, including agent writes.
      SELECT * INTO previous_note FROM objects WHERE space=ns AND key='memory' FOR UPDATE;
      IF op <> 'put' AND k IS DISTINCT FROM coalesce(previous_note.updated_at::text,'new') THEN
        RETURN jsonb_build_object('value','stale');
      END IF;
      IF op='memory-restore' THEN
        SELECT value INTO next_text FROM events WHERE space=ns AND key='memory-history' AND seq::text=v;
        IF NOT FOUND THEN RETURN jsonb_build_object('value','stale'); END IF;
      ELSE
        next_text := v;
      END IF;
      IF coalesce(previous_note.value,'') IS DISTINCT FROM next_text THEN
        INSERT INTO events(space,key,value,created_at)
          VALUES(ns,'memory-history',coalesce(previous_note.value,''),coalesce(previous_note.updated_at,clock_timestamp()));
        DELETE FROM events WHERE seq IN (SELECT seq FROM events WHERE space=ns AND key='memory-history' ORDER BY seq DESC OFFSET 12);
        INSERT INTO objects(space,key,value) VALUES(ns,'memory',next_text)
          ON CONFLICT(space,key) DO UPDATE SET value=excluded.value,updated_at=clock_timestamp();
      END IF;
      RETURN jsonb_build_object('value','');
    END IF;
    IF starts_with(k,'skills/') THEN
      PERFORM 1 FROM objects WHERE space=ns AND key=k FOR UPDATE;
      IF FOUND THEN
        IF (SELECT value FROM objects WHERE space=ns AND key=k)=v THEN RETURN jsonb_build_object('value',''); END IF;
        PERFORM ratchet_private.revoke_skill(ns,substr(k,8));
      END IF;
    END IF;
    INSERT INTO objects(space,key,value,run_guard)
      VALUES(ns,k,v,CASE WHEN starts_with(k,'jobs/') OR starts_with(k,'custom/') OR starts_with(k,'skills/')
        THEN gen_random_uuid() END)
      ON CONFLICT(space,key) DO UPDATE SET value=excluded.value,
        updated_at=clock_timestamp(),run_guard=excluded.run_guard;
    DELETE FROM events WHERE space=ns AND key=k;
  WHEN 'append' THEN
    INSERT INTO objects(space,key,value) VALUES(ns,k,'')
      ON CONFLICT(space,key) DO UPDATE SET updated_at=clock_timestamp();
    INSERT INTO events(space,key,value) VALUES(ns,k,v);
  WHEN 'get' THEN
    SELECT o.value || coalesce((SELECT string_agg(t.value,'' ORDER BY seq)
      FROM (SELECT seq,value,sum(octet_length(value)) OVER (ORDER BY seq DESC) AS bytes
        FROM (SELECT seq,value FROM events WHERE space=ns AND key=k ORDER BY seq DESC LIMIT 256) recent) t
      WHERE bytes <= 4194304),'')
      INTO result FROM objects o WHERE o.space=ns AND o.key=k;
  WHEN 'list' THEN
    SELECT string_agg(substr(key,length(k)+1),chr(10) ORDER BY updated_at DESC) INTO result
      FROM (SELECT key,updated_at FROM objects WHERE space=ns AND starts_with(key,k)
        ORDER BY updated_at DESC LIMIT 512) t;
  WHEN 'delete-chat' THEN
    IF starts_with(k,'job-') THEN
      UPDATE objects SET value=(value::jsonb||'{"deleted":true}'::jsonb)::text
        WHERE space=ns AND key='pending-runs/'||substr(k,5);
    END IF;
    DELETE FROM objects WHERE space=ns AND key IN ('sessions/'||k, 'titles/'||k);
    DELETE FROM events WHERE space=ns AND key='sessions/'||k;
  WHEN 'delete' THEN
    IF starts_with(k,'skills/') THEN
      PERFORM 1 FROM objects WHERE space=ns AND key=k FOR UPDATE;
      PERFORM ratchet_private.revoke_skill(ns,substr(k,8));
    ELSIF starts_with(k,'jobs/') THEN
      DELETE FROM objects WHERE space=ns AND key='report-bound/'||substr(k,6);
    ELSIF starts_with(k,'custom/') THEN
      RAISE EXCEPTION 'A reviewed removal is required';
    END IF;
    DELETE FROM objects WHERE space=ns AND key=k;
    DELETE FROM events WHERE space=ns AND key=k;
  ELSE RAISE EXCEPTION 'Unknown operation';
  END CASE;
  RETURN jsonb_build_object('value',coalesce(result,''));
END $$;
REVOKE ALL ON FUNCTION public.ratchet(text,text,text,text) FROM PUBLIC;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ratchet_api') THEN
    CREATE ROLE ratchet_api NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO ratchet_api;
GRANT EXECUTE ON FUNCTION public.ratchet(text,text,text,text) TO ratchet_api;
