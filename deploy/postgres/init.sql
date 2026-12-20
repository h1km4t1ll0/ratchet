-- The REST role has access to the RPC only, never to the tables.
CREATE SCHEMA IF NOT EXISTS ratchet_private;
CREATE TABLE IF NOT EXISTS ratchet_private.objects (
    space text NOT NULL, key text NOT NULL, value text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (space, key)
);
-- A manual action is conditional on the job last displayed. Keep this
-- revision outside the user definition and rotate it even on a manual claim.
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
CREATE OR REPLACE FUNCTION ratchet_private.auth(ns text, ticket text, data jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ratchet_private AS $$
DECLARE
  cmd text := data->>'op';
  team text := coalesce(data->>'tenant','default');
  usr text := lower(trim(data->>'username'));
  pass text := data->>'password';
  level text := data->>'role';
  tok text;
  acc accounts%ROWTYPE;
  out_data jsonb;
  valid_names bool;
  valid_password bool;
  first_run bool;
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
    RETURN jsonb_build_object('authenticated',true,'username',acc.username,'tenant',acc.tenant,'role',acc.role)::text;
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

-- Each transition is one RPC transaction. Keep only the reviewed identity
-- and report metadata in transit, never the task prompt or program source.
CREATE OR REPLACE FUNCTION ratchet_private.job_run(op text, ns text, k text, data jsonb)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, ratchet_private AS $$
DECLARE
  slot text := 'pending-runs/' || k;
  source text;
  guard uuid;
  job jsonb;
  receipt jsonb;
  report jsonb;
  event jsonb;
  due bigint;
  started bigint;
  advance bigint;
  recovered boolean;
  uncertain boolean;
  session_id text := 'job-' || k;
BEGIN
  IF k IS NULL OR k !~ '^[A-Za-z0-9_-]{1,58}$' THEN RAISE EXCEPTION 'Invalid task'; END IF;
  IF op = 'run-reserve' THEN
    SELECT value,run_guard INTO source,guard FROM objects WHERE space=ns AND key='jobs/'||k FOR UPDATE;
    IF NOT FOUND OR source IS DISTINCT FROM data->>'source' THEN
      RAISE EXCEPTION 'Task changed';
    END IF;
    IF data ? 'guard' AND (guard IS NULL OR data->>'guard' IS DISTINCT FROM replace(guard::text,'-','')) THEN
      RETURN 'changed';
    END IF;
    job := source::jsonb;
    IF (job ? 'localTool') IS DISTINCT FROM EXISTS(
        SELECT FROM objects WHERE space=ns AND key='report-bound/'||k) OR job ? 'revoked' THEN
      RAISE EXCEPTION 'Local report binding changed';
    END IF;
    due := (data->>'scheduledFor')::bigint;
    started := (data->>'time')::bigint;
    advance := (data->>'next')::bigint;
    IF (job->>'id'=k AND started>0 AND (
          (due=0 AND advance=(job->>'next')::bigint) OR
          (due>0 AND due=(job->>'next')::bigint AND due<=started AND advance>started
             AND NOT coalesce((job->>'paused')::boolean,false)))) IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid task clock';
    END IF;
    receipt := jsonb_build_object('id',k,'runId',replace(gen_random_uuid()::text,'-',''),
      'time',started,'scheduledFor',due,'next',advance,'phase','reserved',
      'executable',coalesce(job->>'executable',''),'title',coalesce(job->>'title',k),
      'chat',job ? 'script' OR job ? 'localTool' OR job->>'prompt'='/evolve');
    -- A conflicting slot rolls back the entire claim, including the clock.
    INSERT INTO objects(space,key,value) VALUES(ns,slot,receipt::text);
    UPDATE objects SET
      run_guard=gen_random_uuid(),
      value=CASE WHEN due>0 THEN jsonb_set(job,'{next}',to_jsonb(advance))::text ELSE value END,
      updated_at=CASE WHEN due>0 THEN clock_timestamp() ELSE updated_at END
      WHERE space=ns AND key='jobs/'||k;
    -- Bind only the response to the consumed revision. The new one is
    -- available through a fresh state read, never through an old request.
    IF data ? 'guard' THEN receipt := receipt||jsonb_build_object('guard',data->>'guard'); END IF;
    RETURN receipt::text;
  END IF;

  SELECT value::jsonb INTO receipt FROM objects WHERE space=ns AND key=slot FOR UPDATE;
  IF op='run-pending' THEN RETURN coalesce((receipt-'result')::text,''); END IF;
  IF NOT FOUND OR receipt->>'id' IS DISTINCT FROM k OR
      receipt->>'runId' IS DISTINCT FROM data->>'runId' THEN RETURN 'stale'; END IF;

  IF op='run-record' THEN
    IF jsonb_typeof(data->'ok') IS DISTINCT FROM 'boolean'
        OR jsonb_typeof(data->'result') IS DISTINCT FROM 'string' THEN RETURN 'invalid'; END IF;
    report := jsonb_build_object('phase','recorded','ok',data->'ok','result',data->'result');
    IF receipt->>'phase'='recorded' THEN
      -- A lost acknowledgement permits an identical write, never a replacement.
      RETURN CASE WHEN receipt @> report THEN 'recorded' ELSE 'stale' END;
    END IF;
    IF receipt->>'phase' IS DISTINCT FROM 'reserved' THEN RETURN 'stale'; END IF;
    UPDATE objects SET value=(receipt||report)::text,updated_at=clock_timestamp() WHERE space=ns AND key=slot;
    RETURN 'recorded';
  END IF;

  IF op<>'run-publish' OR receipt->>'phase' IS DISTINCT FROM data->>'phase'
      OR jsonb_typeof(data->'recovered') IS DISTINCT FROM 'boolean' THEN RETURN 'stale'; END IF;
  recovered := (data->>'recovered')::boolean;
  uncertain := receipt->>'phase'='reserved';
  IF uncertain AND recovered THEN
    receipt := receipt || jsonb_build_object('ok',false,'result',
      'The outcome could not be confirmed. Hex did not repeat the action.');
  ELSIF receipt->>'phase' IS DISTINCT FROM 'recorded' THEN
    RETURN 'stale';
  END IF;
  event := jsonb_build_object('runId',receipt->'runId','scheduledFor',receipt->'scheduledFor',
    'executable',receipt->'executable','recovered',recovered,'status',
    CASE WHEN uncertain THEN 'unknown' WHEN receipt->'ok'='true'::jsonb THEN 'success' ELSE 'failed' END);
  -- Agent jobs already trace their own replies. A deleted conversation stays deleted.
  IF ((receipt->>'chat')::boolean OR uncertain) AND NOT (receipt ? 'deleted') THEN
    INSERT INTO objects(space,key,value) VALUES(ns,'titles/'||session_id,'Hex · '||(receipt->>'title'))
      ON CONFLICT(space,key) DO UPDATE SET value=excluded.value WHERE objects.value='';
    PERFORM public.ratchet('append',ns,'sessions/'||session_id,(event || jsonb_build_object(
      'time',floor(extract(epoch FROM clock_timestamp())*1000)::bigint,'job',receipt->'title',
      'role',CASE WHEN receipt->'ok'='true'::jsonb THEN 'assistant' ELSE 'error' END,
      'content',receipt->'result'))::text||chr(10));
  END IF;
  PERFORM public.ratchet('append',ns,'jobs',(event || jsonb_build_object('id',k,'title',receipt->'title',
    'time',receipt->'time','ok',receipt->'ok','result',receipt->'result'))::text||chr(10));
  DELETE FROM objects WHERE space=ns AND key=slot;
  RETURN 'published';
END $$;
REVOKE ALL ON FUNCTION ratchet_private.job_run(text,text,text,jsonb) FROM PUBLIC;

-- Never substitute an edited instruction for the one that was reviewed.
-- Remove private data and stop the public clocks in the same transaction.
CREATE OR REPLACE FUNCTION ratchet_private.revoke_skill(ns text, skill text)
RETURNS void LANGUAGE sql SET search_path = pg_catalog, ratchet_private AS $$
  WITH lost AS (
    DELETE FROM objects WHERE space=ns AND
      CASE WHEN starts_with(key,'report-review/') OR starts_with(key,'report-bound/')
        THEN value::jsonb->>'sourceKind'='skill' AND value::jsonb->>'input'=skill ELSE false END
    RETURNING key
  )
  UPDATE objects SET run_guard=gen_random_uuid(),updated_at=clock_timestamp(),
    value=(value::jsonb||'{"revoked":true,"next":0,"paused":true}'::jsonb)::text
    WHERE space=ns AND key IN (SELECT 'jobs/'||substr(key,14) FROM lost WHERE starts_with(key,'report-bound/'))
$$;
REVOKE ALL ON FUNCTION ratchet_private.revoke_skill(text,text) FROM PUBLIC;

-- A preview grants nothing. Approval consumes one expiring review and
-- commits its private input and public clock together. Reinstalling the
-- exact executable creates a new generation of the workspace tool.
CREATE OR REPLACE FUNCTION ratchet_private.local_report(op text, ns text, k text, v text)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, ratchet_private AS $$
DECLARE
  plan jsonb;
  update_data jsonb;
  result text;
  id text := 'local-'||k;
  selected text;
  expiry timestamptz := clock_timestamp()-interval '15 minutes';
BEGIN
  IF op IN ('report-tool','report-skill') THEN
    SELECT jsonb_build_object('record',value,'generation',replace(run_guard::text,'-',''))::text INTO result
      FROM objects WHERE space=ns AND key=(CASE WHEN op='report-skill' THEN 'skills/' ELSE 'custom/' END)||k
        AND run_guard IS NOT NULL;
    RETURN result;
  END IF;
  IF op='report-preview' THEN
    DELETE FROM objects WHERE space=ns AND starts_with(key,'report-review/') AND updated_at<=expiry;
    IF (SELECT count(*) FROM objects WHERE space=ns AND starts_with(key,'report-review/'))>=16 THEN
      RETURN 'full';
    END IF;
    result := replace(gen_random_uuid()::text,'-','');
    INSERT INTO objects(space,key,value) VALUES(ns,'report-review/'||result,v);
    RETURN result;
  END IF;
  IF op='report-clock' THEN
    update_data := v::jsonb;
    UPDATE objects SET run_guard=gen_random_uuid(),updated_at=clock_timestamp(),
      value=(value::jsonb||jsonb_build_object('paused',update_data->'paused','next',update_data->'next'))::text
      WHERE space=ns AND key='jobs/'||k AND value::jsonb ? 'localTool' AND NOT value::jsonb ? 'revoked'
        AND (update_data->>'next')::bigint>=0
        AND ((update_data->>'next')::bigint=0)=(update_data->>'paused')::boolean;
    RETURN CASE WHEN FOUND THEN 'updated' ELSE 'changed' END;
  END IF;
  SELECT value::jsonb INTO plan FROM objects WHERE space=ns AND key='report-review/'||k
    AND updated_at>expiry FOR UPDATE;
  IF NOT FOUND THEN RETURN ''; END IF;
  IF op='report-review' THEN RETURN plan::text; END IF;
  IF op<>'report-enable' THEN RAISE EXCEPTION 'Invalid report operation'; END IF;
  update_data := v::jsonb;
  selected := plan->>'tool';
  IF plan IS DISTINCT FROM update_data->'review' OR (update_data->>'next')::bigint<=0
      OR (SELECT count(*) FROM objects WHERE space=ns AND starts_with(key,'jobs/'))>=64
      OR EXISTS(SELECT FROM objects WHERE space=ns AND key IN ('pending-runs/'||id,'titles/job-'||id)) THEN
    RETURN '';
  END IF;
  IF plan->>'sourceKind'='skill' THEN
    PERFORM 1 FROM objects WHERE space=ns AND key='skills/'||(plan->>'input')
      AND replace(run_guard::text,'-','')=plan->>'skillVersion' FOR UPDATE;
    IF NOT FOUND THEN RETURN ''; END IF;
  END IF;
  PERFORM 1 FROM objects WHERE space=ns AND key='custom/'||selected
    AND replace(run_guard::text,'-','')=plan->>'generation' FOR UPDATE;
  IF NOT FOUND THEN RETURN ''; END IF;
  INSERT INTO objects(space,key,value) VALUES(ns,'report-bound/'||id,(plan-'result')::text);
  INSERT INTO objects(space,key,value,run_guard) VALUES(ns,'jobs/'||id,
    jsonb_build_object('id',id,'title',selected,'localTool',selected,'prompt','','paused',false,
      'sourceKind',plan->'sourceKind','executable',plan->'proof','minutes',plan->'minutes',
      'next',update_data->'next')::text,gen_random_uuid());
  DELETE FROM objects WHERE space=ns AND key='report-review/'||k;
  RETURN id;
END $$;
REVOKE ALL ON FUNCTION ratchet_private.local_report(text,text,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.ratchet(op text, ns text, k text, v text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ratchet_private AS $$
DECLARE result text; previous_note objects%ROWTYPE; next_text text;
BEGIN
  IF ns = '' OR length(ns) > 80 OR length(k) > 160 OR octet_length(v)>2097152 THEN
    RAISE EXCEPTION 'Invalid record';
  END IF;
  CASE op
  WHEN 'auth' THEN result := ratchet_private.auth(ns,k,v::jsonb);
  WHEN 'run-reserve', 'run-record', 'run-publish', 'run-pending' THEN
    result := ratchet_private.job_run(op,ns,k,CASE WHEN op='run-pending' THEN '{}'::jsonb ELSE v::jsonb END);
  WHEN 'report-tool','report-skill','report-preview','report-review','report-enable','report-clock' THEN
    result := ratchet_private.local_report(op,ns,k,v);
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
      -- A revoked grant cannot resume, even after an identical reinstall.
      UPDATE objects SET run_guard=gen_random_uuid(),updated_at=clock_timestamp(),
        value=(value::jsonb||'{"revoked":true,"next":0,"paused":true}'::jsonb)::text
        WHERE space=ns AND CASE WHEN starts_with(key,'jobs/') THEN value::jsonb->>'localTool'=substr(k,8) ELSE false END;
      DELETE FROM objects WHERE space=ns AND
        CASE WHEN starts_with(key,'report-review/') OR starts_with(key,'report-bound/')
          THEN value::jsonb->>'tool'=substr(k,8) ELSE false END;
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
