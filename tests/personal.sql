-- Use only a disposable cluster. No login password or provider is needed.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.feedback(ns text, ticket text, data jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('auth',ns,ticket,data::text)->>'value')::jsonb
$$;
DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  owner_key text := encode(public.gen_random_bytes(32),'hex');
  other_key text := encode(public.gen_random_bytes(32),'hex');
  team_key text := encode(public.gen_random_bytes(32),'hex');
  second_key text := encode(public.gen_random_bytes(32),'hex');
  request jsonb := '{"op":"personal","action":"read","expected":{"tenant":"default","username":"person"}}';
  admin_read jsonb := request||'{"expected":{"tenant":"default","username":"owner"}}';
  team_read jsonb := request||'{"expected":{"tenant":"team","username":"person"}}';
  empty_counts jsonb := '[[0,0],[0,0],[0,0],[0,0]]';
  original jsonb; member jsonb; team jsonb; enabled jsonb; result jsonb;
  vote jsonb; reset_request jsonb; invalid jsonb;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin',''), (ns,'default','person','operator',''),
          (ns,'team','person','viewer','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(owner_key,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(other_key,'sha256'),ns,'default','person',now()+interval '1 hour'),
    (public.digest(second_key,'sha256'),ns,'default','person',now()+interval '1 hour'),
    (public.digest(team_key,'sha256'),ns,'team','person',now()+interval '1 hour');

  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.accounts','SELECT');
  ASSERT pg_temp.feedback(ns,'',request)->>'authenticated'='false';
  ASSERT pg_temp.feedback(ns||'_other',other_key,request)->>'authenticated'='false';
  original := pg_temp.feedback(ns,owner_key,admin_read);
  member := pg_temp.feedback(ns,other_key,request);
  team := pg_temp.feedback(ns,team_key,team_read);
  ASSERT pg_temp.feedback(ns,team_key,request)->>'error'='AUTH';
  ASSERT pg_temp.feedback(ns,owner_key,request)->>'error'='AUTH';
  ASSERT pg_temp.feedback(ns,other_key,request-'expected')->>'error'='AUTH';
  ASSERT member=jsonb_build_object('enabled',false,'revision',(member->>'revision')::uuid,'counts',empty_counts);
  ASSERT original<>member AND team<>member AND team<>original;
  ASSERT pg_temp.feedback(ns,second_key,request)=member;
  ASSERT pg_temp.feedback(ns,owner_key,request||'{"username":"person"}') ? 'error';
  ASSERT pg_temp.feedback(ns,other_key,request||'{"tenant":"team"}') ? 'error';

  vote := request||jsonb_build_object('action','vote','item',3,'useful',true,'revision',member->'revision');
  ASSERT pg_temp.feedback(ns,other_key,vote) ? 'error';
  enabled := request||jsonb_build_object('action','enable','revision',member->'revision');
  ASSERT pg_temp.feedback(ns,owner_key,enabled) ? 'error';
  ASSERT pg_temp.feedback(ns,team_key,enabled) ? 'error';
  result := pg_temp.feedback(ns,other_key,enabled);
  ASSERT result->'enabled'='true'::jsonb AND result->'counts'=empty_counts;
  ASSERT pg_temp.feedback(ns,second_key,enabled) ? 'error';
  vote := vote || jsonb_build_object('revision',result->'revision');
  FOR invalid IN SELECT value FROM jsonb_array_elements('[
    {"item":-1},{"item":4},{"item":1.5},{"item":"0"},{"item":null},{"item":true},
    {"useful":null},{"useful":"true"},{"useful":0},{"revision":null},{"enabled":true},
    {"counts":[]},{"tenant":"team"},{"username":"owner"},{"action":"enable"},{"action":"reset"}
  ]') LOOP
    ASSERT pg_temp.feedback(ns,other_key,vote||invalid) ? 'error';
  END LOOP;
  ASSERT pg_temp.feedback(ns,other_key,vote-'revision') ? 'error';
  ASSERT pg_temp.feedback(ns,other_key,vote-'useful') ? 'error';
  ASSERT pg_temp.feedback(ns,other_key,vote-'item') ? 'error';
  ASSERT pg_temp.feedback(ns,second_key,request)=result;

  result := pg_temp.feedback(ns,other_key,vote);
  ASSERT result->'counts'='[[0,0],[0,0],[0,0],[1,0]]'::jsonb;
  ASSERT pg_temp.feedback(ns,second_key,vote) ? 'error';
  reset_request := request||jsonb_build_object('action','reset','revision',result->'revision');
  FOR i IN 1..255 LOOP
    vote := vote||jsonb_build_object('revision',result->'revision','item',0,'useful',false);
    result := pg_temp.feedback(ns,second_key,vote);
  END LOOP;
  ASSERT result->'counts'='[[0,255],[0,0],[0,0],[1,0]]'::jsonb;
  ASSERT pg_temp.feedback(ns,other_key,reset_request) ? 'error';
  vote := vote||jsonb_build_object('revision',result->'revision');
  ASSERT pg_temp.feedback(ns,other_key,vote) ? 'error';
  ASSERT pg_temp.feedback(ns,other_key,request)=result;
  ASSERT pg_temp.feedback(ns,owner_key,admin_read)=original;
  ASSERT pg_temp.feedback(ns,team_key,team_read)=team;
  ASSERT pg_temp.feedback(ns,owner_key,'{"op":"members"}')::text NOT LIKE '%counts%';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.audit WHERE installation=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.objects WHERE space=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.events WHERE space=ns);

  reset_request := reset_request||jsonb_build_object('revision',result->'revision');
  result := pg_temp.feedback(ns,other_key,reset_request);
  ASSERT result->'enabled'='false'::jsonb AND result->'counts'=empty_counts;
  ASSERT result->'revision'<>reset_request->'revision';
  ASSERT pg_temp.feedback(ns,other_key,reset_request) ? 'error';
  ASSERT pg_temp.feedback(ns,other_key,enabled) ? 'error';
  ASSERT pg_temp.feedback(ns,second_key,request)=result;
  enabled := enabled||jsonb_build_object('revision',result->'revision');
  result := pg_temp.feedback(ns,second_key,enabled);
  vote := vote||jsonb_build_object('revision',result->'revision');
  UPDATE ratchet_private.sessions SET expires=now()-interval '1 second' WHERE hash=public.digest(other_key,'sha256');
  ASSERT pg_temp.feedback(ns,other_key,vote)->>'authenticated'='false';
  ASSERT pg_temp.feedback(ns,second_key,request)=result;
  ASSERT pg_temp.feedback(ns,second_key,vote)->'counts'='[[0,1],[0,0],[0,0],[0,0]]'::jsonb;

  -- Reusing the same username must not resurrect its earlier votes or sessions.
  DELETE FROM ratchet_private.accounts WHERE installation=ns AND tenant='default' AND username='person';
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','person','operator','');
  ASSERT pg_temp.feedback(ns,second_key,request)->>'authenticated'='false';
  other_key := encode(public.gen_random_bytes(32),'hex');
  INSERT INTO ratchet_private.sessions VALUES(public.digest(other_key,'sha256'),ns,'default','person',now()+interval '1 hour');
  result := pg_temp.feedback(ns,other_key,request);
  ASSERT result->'enabled'='false'::jsonb AND result->'counts'=empty_counts;
  ASSERT result->'revision'<>member->'revision';
  ASSERT pg_temp.feedback(ns,team_key,team_read)=team;
END $$;
ROLLBACK;
