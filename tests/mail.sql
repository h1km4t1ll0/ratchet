-- Disposable PostgreSQL only. No provider requests, real addresses or
-- application passwords. Every key and credential lives in this transaction.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.mail(ns text,ticket text,payload jsonb)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet('mail',ns,ticket,payload::text)->>'value')::jsonb
$$;

DO $$
DECLARE
  ns text := 'test_' || replace(gen_random_uuid()::text,'-','');
  ticket text := encode(public.gen_random_bytes(32),'hex');
  member text := encode(public.gen_random_bytes(32),'hex');
  team text := encode(public.gen_random_bytes(32),'hex');
  viewer text := encode(public.gen_random_bytes(32),'hex');
  pass text := encode(public.gen_random_bytes(32),'hex');
  password text := encode(public.gen_random_bytes(20),'hex');
  req jsonb := jsonb_build_object('provider','gmail','key',pass,'action','read',
    'expected',jsonb_build_object('tenant','default','username','owner'));
  peer_req jsonb := req||'{"expected":{"tenant":"default","username":"member"}}';
  team_req jsonb := req||'{"expected":{"tenant":"team","username":"owner"}}';
  viewer_req jsonb := req||'{"expected":{"tenant":"default","username":"reader"}}';
  credential jsonb := jsonb_build_object('provider','gmail','address','owner@example.invalid','password',password);
  initial jsonb; member_box jsonb; team_box jsonb; profile jsonb; prepared jsonb; prior jsonb;
  create_link jsonb; operation jsonb; other jsonb; bad jsonb; service text; ciphertext bytea;
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash)
    VALUES(ns,'default','owner','admin',''),(ns,'default','member','operator',''),
      (ns,'default','reader','viewer',''),(ns,'team','owner','admin','');
  INSERT INTO ratchet_private.sessions VALUES
    (public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour'),
    (public.digest(member,'sha256'),ns,'default','member',now()+interval '1 hour'),
    (public.digest(viewer,'sha256'),ns,'default','reader',now()+interval '1 hour'),
    (public.digest(team,'sha256'),ns,'team','owner',now()+interval '1 hour');

  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.mail_links','SELECT');
  ASSERT NOT has_table_privilege('ratchet_api','ratchet_private.mail_links','INSERT');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.mail(text,text,jsonb)','EXECUTE');
  ASSERT pg_temp.mail(ns,'',req)->>'error'='AUTH';
  ASSERT pg_temp.mail(ns||'_other',ticket,req)->>'error'='AUTH';
  ASSERT pg_temp.mail(ns,ticket,req-'expected')->>'error'='AUTH';
  ASSERT pg_temp.mail(ns,member,req)->>'error'='AUTH';
  ASSERT pg_temp.mail(ns,team,req)->>'error'='AUTH';
  ASSERT pg_temp.mail(ns,viewer,viewer_req)->>'error'='Insufficient permissions';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"action":"send"},{"provider":"unknown"},{"provider":null},{"action":null},{"key":"short"},{"key":null}]')
  LOOP
    ASSERT pg_temp.mail(ns,ticket,req||bad) ? 'error';
  END LOOP;
  initial := pg_temp.mail(ns,ticket,req);
  member_box := pg_temp.mail(ns,member,peer_req);
  team_box := pg_temp.mail(ns,team,team_req);
  ASSERT initial=jsonb_build_object('linked',false,'provider','gmail','checked',0,'address','',
    'revision',(initial->>'revision')::uuid);
  ASSERT member_box->>'linked'='false' AND team_box->>'linked'='false';

  create_link := req||jsonb_build_object('action','link','credential',credential,'revision',initial->'revision');
  ASSERT pg_temp.mail(ns,ticket,create_link-'revision') ? 'error';
  ASSERT pg_temp.mail(ns,ticket,create_link||'{"revision":"stale"}') ? 'error';
  ASSERT pg_temp.mail(ns,ticket,create_link-'credential') ? 'error';
  ASSERT pg_temp.mail(ns,ticket,create_link||'{"provider":"icloud"}') ? 'error';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"provider":"yandex"},{"address":""},{"password":""},{"password":null},{"headers":["private"]}]')
  LOOP
    ASSERT pg_temp.mail(ns,ticket,create_link||jsonb_build_object('credential',credential||bad)) ? 'error';
  END LOOP;
  ASSERT pg_temp.mail(ns,ticket,req)=initial;
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.mail_links WHERE installation=ns);

  -- Reads and mutations return account metadata only. The worker must
  -- supply the same owner and current revision to prepare a refresh.
  profile := pg_temp.mail(ns,ticket,create_link);
  ASSERT profile=jsonb_build_object('linked',true,'provider','gmail','address',credential->'address',
    'checked',(profile->>'checked')::bigint,'revision',(profile->>'revision')::uuid);
  ASSERT (profile->>'checked')::bigint>0 AND profile->'revision'<>initial->'revision';
  ASSERT pg_temp.mail(ns,ticket,req)=profile;
  ASSERT pg_temp.mail(ns,ticket,create_link) ? 'error';
  ASSERT pg_temp.mail(ns,ticket,create_link||jsonb_build_object('revision',profile->'revision')) ? 'error';
  ASSERT pg_temp.mail(ns,member,peer_req)=member_box;
  ASSERT pg_temp.mail(ns,team,team_req)=team_box;
  SELECT l.credential INTO ciphertext FROM ratchet_private.mail_links l
    WHERE l.installation=ns AND l.tenant='default' AND l.username='owner' AND l.provider='gmail';
  ASSERT position(convert_to(password,'UTF8') IN ciphertext)=0;
  ASSERT position(convert_to(credential->>'address','UTF8') IN ciphertext)=0;
  ASSERT public.pgp_sym_decrypt(ciphertext,pass)::jsonb=credential;
  operation := req||jsonb_build_object('action','prepare','revision',profile->'revision');
  ASSERT pg_temp.mail(ns,ticket,operation||jsonb_build_object('revision',initial->'revision')) ? 'error';
  ASSERT pg_temp.mail(ns,member,operation)->>'error'='AUTH';
  ASSERT pg_temp.mail(ns,team,operation)->>'error'='AUTH';
  ASSERT pg_temp.mail(ns,member,operation||peer_req||'{"action":"prepare"}') ? 'error';
  prepared := pg_temp.mail(ns,ticket,operation);
  ASSERT prepared=jsonb_build_object('credential',credential);
  ASSERT pg_temp.mail(ns,ticket,req)=profile;
  prior := profile;
  profile := pg_temp.mail(ns,ticket,operation||'{"action":"refresh"}');
  ASSERT profile->'revision'<>prior->'revision' AND (profile->>'checked')::bigint>=(prior->>'checked')::bigint;
  ASSERT profile-ARRAY['revision','checked']=prior-ARRAY['revision','checked'];
  ASSERT pg_temp.mail(ns,ticket,operation||'{"action":"refresh"}') ? 'error';
  ASSERT pg_temp.mail(ns,ticket,operation||'{"action":"disconnect"}') ? 'error';

  -- Mailboxes have separate slots. All of one owner's providers share
  -- one revision, so a stale tab cannot commit an old refresh.
  FOREACH service IN ARRAY ARRAY['icloud','yandex'] LOOP
    prior := profile;
    other := req||jsonb_build_object('provider',service);
    profile := pg_temp.mail(ns,ticket,other);
    ASSERT profile->>'linked'='false' AND profile->'revision'=prior->'revision';
    profile := pg_temp.mail(ns,ticket,other||jsonb_build_object('action','link','revision',prior->'revision',
      'credential',credential||jsonb_build_object('provider',service,'address',service||'@example.invalid')));
    ASSERT profile->>'linked'='true' AND profile->>'address'=service||'@example.invalid';
    ASSERT profile->'revision'<>prior->'revision' AND position(password IN profile::text)=0;
    ASSERT pg_temp.mail(ns,ticket,req)->'address'=credential->'address';
    ASSERT pg_temp.mail(ns,ticket,operation||jsonb_build_object('revision',prior->'revision')) ? 'error';
  END LOOP;
  ASSERT (SELECT count(*) FROM ratchet_private.mail_links WHERE installation=ns)=3;
  member_box := pg_temp.mail(ns,member,peer_req||jsonb_build_object('action','link','revision',member_box->'revision',
    'credential',credential||'{"address":"other@example.invalid"}'));
  team_box := pg_temp.mail(ns,team,team_req||jsonb_build_object('action','link','revision',team_box->'revision',
    'credential',credential||'{"address":"team@example.invalid"}'));
  ASSERT member_box->>'address'='other@example.invalid' AND team_box->>'address'='team@example.invalid';
  ASSERT pg_temp.mail(ns,ticket,req)->'address'=credential->'address';

  -- Neither the credentials nor any mailbox metadata belong in shared
  -- chat history, account listings, the event stream or private Radar.
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.objects WHERE space IN (ns,ns||':team'));
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.events WHERE space IN (ns,ns||':team'));
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.audit WHERE installation=ns);
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_items WHERE installation=ns);
  FOR service IN SELECT unnest(ARRAY['me','members']) LOOP
    other := (public.ratchet('auth',ns,ticket,jsonb_build_object('op',service)::text)->>'value')::jsonb;
    ASSERT NOT other ? 'error' AND position('@example.invalid' IN other::text)=0;
    ASSERT position(password IN other::text)=0 AND position(pass IN other::text)=0;
  END LOOP;

  operation := req||jsonb_build_object('action','prepare','revision',profile->'revision');
  ASSERT pg_temp.mail(ns,ticket,operation)=prepared;
  profile := pg_temp.mail(ns,ticket,operation||'{"action":"disconnect"}');
  ASSERT profile-'revision'=initial-'revision' AND profile->'revision'<>operation->'revision';
  ASSERT pg_temp.mail(ns,ticket,operation||'{"action":"refresh"}') ? 'error';
  ASSERT pg_temp.mail(ns,ticket,operation||jsonb_build_object('revision',profile->'revision')) ? 'error';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.mail_links WHERE installation=ns
    AND tenant='default' AND username='owner' AND provider='gmail');
  ASSERT pg_temp.mail(ns,ticket,req||'{"provider":"yandex"}')->>'linked'='true';
  ASSERT pg_temp.mail(ns,ticket,req||'{"provider":"icloud"}')->>'linked'='true';
  ASSERT pg_temp.mail(ns,member,peer_req)=member_box AND pg_temp.mail(ns,team,team_req)=team_box;

  UPDATE ratchet_private.accounts SET role='viewer' WHERE installation=ns AND tenant='default' AND username='owner';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.mail_links
    WHERE installation=ns AND tenant='default' AND username='owner');
  ASSERT pg_temp.mail(ns,ticket,req)->>'error'='Insufficient permissions';
  ASSERT pg_temp.mail(ns,team,team_req)=team_box;
  DELETE FROM ratchet_private.accounts WHERE installation=ns AND tenant='team';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.mail_links WHERE installation=ns AND tenant='team');
  UPDATE ratchet_private.sessions SET expires=now()-interval '1 second' WHERE installation=ns;
  ASSERT pg_temp.mail(ns,member,peer_req)->>'error'='AUTH';
END $$;
ROLLBACK;
