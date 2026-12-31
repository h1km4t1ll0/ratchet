-- A rating may influence another chat only for the same owner.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
CREATE FUNCTION pg_temp.api(ns text,ticket text,payload jsonb DEFAULT '{}',op text DEFAULT 'auth')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT (public.ratchet(op,ns,ticket,(
    '{"action":"read","expected":{"tenant":"default","username":"owner"}}'::jsonb||
    CASE WHEN op='auth' THEN '{"op":"radar"}'::jsonb ELSE '{}'::jsonb END||payload)::text)->>'value')::jsonb
$$;
CREATE FUNCTION pg_temp.job(ns text,watch uuid)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT j FROM jsonb_array_elements((public.ratchet('radar-due',ns,'','')->>'value')::jsonb) j
    WHERE j->>'id'=watch::text
$$;
CREATE FUNCTION pg_temp.finish(ns text,job jsonb,payload jsonb)
RETURNS text LANGUAGE sql AS $$
  SELECT public.ratchet('radar-finish',ns,job->>'id',
    (jsonb_build_object('token',job->'token')||payload)::text)->>'value'
$$;

DO $$
DECLARE
  ns text := 'sample_'||gen_random_uuid();
  ticket text := encode(public.gen_random_bytes(32),'hex');
  seed uuid; target uuid; other uuid; fixed uuid;
  job jsonb; prior jsonb; peer jsonb; settings jsonb; profile jsonb; box jsonb;
  summary jsonb; bad jsonb; saved jsonb; switched jsonb; cooldown timestamptz;
  cold jsonb := '{"semantic":3,"pairwise":0,"context":0,"explore":0,"pairs":0,"votes":0}';
  learned jsonb := '{"semantic":0,"pairwise":0,"context":2,"explore":0,"pairs":0,"votes":1}';
  article jsonb := '{"route":"feed","candidates":2,"site":"news.ycombinator.com",
    "url":"https://news.ycombinator.com/item?id=101","title":"Photography film","excerpt":"","reason":"Title match"}';
  rule jsonb := '{"mode":"lower","term":"sponsored"}';
BEGIN
  INSERT INTO ratchet_private.accounts(installation,tenant,username,role,passhash,radar_enabled)
    VALUES(ns,'default','owner','operator','',true),(ns,'default','other','operator','',true);
  INSERT INTO ratchet_private.sessions VALUES(public.digest(ticket,'sha256'),ns,'default','owner',now()+interval '1 hour');
  ASSERT NOT has_function_privilege('ratchet_api','ratchet_private.radar_ranking(jsonb,boolean)','EXECUTE');
  ASSERT NOT has_function_privilege('ratchet_api',
    'ratchet_private.radar_retire_jobs(ratchet_private.accounts)','EXECUTE');
  INSERT INTO ratchet_private.agenda_state(installation,tenant,username,semantic,memory)
    VALUES(ns,'default','owner',true,true);
  PERFORM public.ratchet('append',ns,'sessions/photo','{"role":"user","content":"I like photography."}');
  PERFORM public.ratchet('append',ns,'sessions/movie','{"role":"user","content":"I like cinema."}');
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source)
    VALUES(ns,'default','owner','Photography','photography','photo','I like photography.') RETURNING id INTO seed;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source,preference)
    VALUES(ns,'default','owner','Cinema','cinema','movie','I like cinema.',rule) RETURNING id INTO target;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source,web)
    VALUES(ns,'default','owner','Cameras','cameras','movie','Equipment',true) RETURNING id INTO fixed;
  INSERT INTO ratchet_private.radar_items(installation,tenant,username,topic,query,chat,source)
    VALUES(ns,'default','other','Cinema','cinema','movie','Another owner') RETURNING id INTO other;
  ASSERT pg_temp.api(ns,ticket) @> '{"rankRatings":true}';

  -- Invalid details must not consume the lease or inject arbitrary evidence.
  job := pg_temp.job(ns,seed);
  ASSERT pg_temp.finish(ns,job,jsonb_build_object('ranking',cold,'route','feed','candidates',2))='skipped';
  ASSERT pg_temp.finish(ns,job,(article-'candidates'-'route')||jsonb_build_object('ranking',cold))='skipped';
  ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',cold,'candidates',0))='skipped';
  FOR bad IN SELECT * FROM jsonb_array_elements('[
    {"semantic":-1},{"semantic":7},{"semantic":"3"},{"semantic":1.5},{"semantic":null},
    {"votes":31},{"votes":-1},{"votes":2,"pairs":2},{"votes":30,"pairs":226},
    {"context":1},{"votes":1,"context":-7},{"pairwise":1},{"votes":2,"pairs":1,"pairwise":13},
    {"explore":1,"votes":1},{"explore":5,"votes":2},{"explore":1,"context":-1,"votes":2},
    {"explore":2,"votes":2,"pairs":1,"pairwise":-1},{"topic":"private"}]')
  LOOP
    ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',cold||bad))='skipped',bad::text;
  END LOOP;
  ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',cold-'context'))='skipped';
  ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',cold))='found';
  ASSERT pg_temp.api(ns,ticket,'{"action":"brain"}') @> jsonb_build_object('items',jsonb_build_array(
    jsonb_build_object('id',seed,'activity',jsonb_build_array(jsonb_build_object('ranking',cold,'matches',1)))));
  box := pg_temp.api(ns,ticket,'{}','inbox');
  ASSERT box::text !~ '"ranking"' AND pg_temp.api(ns,ticket)::text !~ '"(ranking|activity)"';
  box := pg_temp.api(ns,ticket,jsonb_build_object('action','vote','id',box#>'{messages,0,id}','vote',1),'inbox');
  ASSERT box @> '{"messages":[{"vote":1}]}';
  prior := pg_temp.job(ns,target);
  ASSERT prior @> '{"history":[{"query":"photography","title":"Photography film","vote":1}]}';
  peer := pg_temp.job(ns,other);
  ASSERT peer @> '{"history":[],"exclude":[]}' AND NOT peer ? 'preference';
  SELECT ratchet_private.interests_snapshot(a) INTO STRICT summary
    FROM ratchet_private.agenda_state a WHERE installation=ns;
  ASSERT summary->'topics' @> '[{"topic":"photography","useful":1}]';
  job := pg_temp.job(ns,fixed);
  ASSERT public.ratchet('radar-check',ns,fixed::text,job->>'token')->>'value'='allowed';
  SELECT web_until INTO STRICT cooldown FROM ratchet_private.radar_items WHERE id=fixed;

  profile := pg_temp.api(ns,ticket);
  settings := jsonb_build_object('action','rankRatings','enabled',false,'revision',profile->'revision');
  ASSERT pg_temp.api(ns,ticket,settings||'{"expected":{"tenant":"default","username":"other"}}') @> '{"error":"AUTH"}';
  ASSERT pg_temp.api(ns,ticket,settings-'revision') ? 'error';
  FOR bad IN SELECT * FROM jsonb_array_elements('[{"enabled":0},{"enabled":"false"},{"enabled":null},
    {"web":true},{"instant":true},{"query":"expand"},{"item":"another watch"},{"ranking":{}}]')
  LOOP
    ASSERT pg_temp.api(ns,ticket,settings||bad) ? 'error',bad::text;
  END LOOP;
  switched := pg_temp.api(ns,ticket,settings);
  ASSERT switched @> '{"rankRatings":false}' AND switched->'revision'<>profile->'revision';
  ASSERT switched-ARRAY['rankRatings','revision']=profile-ARRAY['rankRatings','revision'];
  ASSERT pg_temp.api(ns,ticket,settings) ? 'error';
  ASSERT pg_temp.api(ns,ticket,'{}','inbox')=box;
  ASSERT pg_temp.api(ns,ticket,'{"action":"brain"}') @> '{"rankRatings":false}';
  ASSERT pg_temp.job(ns,other)=peer;
  ASSERT pg_temp.job(ns,fixed) IS NULL AND (SELECT web_until=cooldown FROM ratchet_private.radar_items WHERE id=fixed);
  ASSERT pg_temp.finish(ns,job,'{}')='skipped';
  ASSERT pg_temp.finish(ns,prior,'{"preferenceApplied":true}')='skipped';
  job := pg_temp.job(ns,target);
  ASSERT job->'token'<>prior->'token' AND job->'preference'=rule;
  ASSERT job @> '{"history":[],"rankRatings":false,"ratedTitles":["Photography film"],"web":false,"scout":false}';
  ASSERT job->'exclude' ? (article->>'url') AND job::text !~ '"vote"';
  SELECT ratchet_private.interests_snapshot(a) INTO STRICT saved
    FROM ratchet_private.agenda_state a WHERE installation=ns;
  ASSERT saved->'topics' @> '[{"topic":"photography","useful":0,"skipped":0}]' AND saved->'stamp'<>summary->'stamp';
  article := article||'{"preferenceApplied":true,"title":"Cinema darkroom","url":"https://news.ycombinator.com/item?id=102"}';
  ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',learned))='skipped';

  -- Re-enabling reuses retained examples. Erasing a source removes them
  -- and retires a sibling's in-flight result without touching another user.
  settings := settings||jsonb_build_object('enabled',true,'revision',switched->'revision');
  ASSERT pg_temp.api(ns,ticket,settings) @> '{"rankRatings":true}';
  ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',cold))='skipped';
  prior := pg_temp.job(ns,target);
  ASSERT prior @> '{"history":[{"vote":1}]}';
  PERFORM public.ratchet('delete-chat',ns,'photo','');
  ASSERT pg_temp.finish(ns,prior,article||jsonb_build_object('ranking',learned))='skipped';
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.radar_votes WHERE item=seed);
  ASSERT pg_temp.api(ns,ticket,'{}','inbox')->'messages'='[]'::jsonb;
  ASSERT pg_temp.job(ns,other)=peer;
  job := pg_temp.job(ns,target);
  ASSERT job @> '{"history":[],"exclude":[]}' AND job->'token'<>prior->'token' AND job->'preference'=rule;
  ASSERT pg_temp.finish(ns,job,article||jsonb_build_object('ranking',cold))='found';
  -- A late release still clears the watch, but cannot train on month-old silence.
  box := pg_temp.api(ns,ticket,'{}','inbox');
  box := pg_temp.api(ns,ticket,jsonb_build_object('action','passive','enabled',true,'revision',box->'revision'),'inbox');
  box := pg_temp.api(ns,ticket,jsonb_build_object('action','expose','id',box#>'{messages,0,id}'),'inbox');
  UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '31 days' WHERE item=target;
  UPDATE ratchet_private.radar_items SET checked_at=now()-interval '31 days' WHERE id=target;
  ASSERT pg_temp.job(ns,target) @> '{"passive":true,"ignored":[]}';
  ASSERT pg_temp.api(ns,ticket,'{}','inbox') @> '{"messages":[{"seen":true,"ignored":false}]}';
  UPDATE ratchet_private.inbox_messages SET exposed_at=now()-interval '25 hours' WHERE item=target;
  prior := pg_temp.job(ns,target);
  ASSERT prior @> '{"ignored":[{"title":"Cinema darkroom"}]}';
  box := pg_temp.api(ns,ticket,jsonb_build_object('action','open','id',box#>'{messages,0,id}'),'inbox');
  ASSERT NOT EXISTS(SELECT FROM ratchet_private.inbox_messages WHERE item=target AND exposed_at IS NOT NULL);
  box := pg_temp.api(ns,ticket,jsonb_build_object('action','passive','enabled',false,'revision',box->'revision'),'inbox');
  ASSERT box @> '{"passive":false}' AND pg_temp.finish(ns,prior,'{"preferenceApplied":true}')='skipped';
  ASSERT pg_temp.job(ns,target)->'token'<>prior->'token';
END $$;
ROLLBACK;
