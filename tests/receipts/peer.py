"""A deliberately fallible receipt peer for the compiled-engine protocol suite.

These tests exercise engine reactions, not SQL transactions or runner proofs.
"""

import json
from uuid import uuid4


def handle(handler, op, key, value):
    server = handler.server
    data = json.loads(value or '{}')
    slot = 'pending-runs/' + key
    records = server.records
    entry = json.loads(records.get(slot, '{}'))
    session = 'sessions/job-' + key

    def refuse():
        server.refusals += 1
        handler.send_error(503)

    if server.before == op or (op == 'run-publish' and server.refuse == session):
        return refuse()

    if op == 'run-pending':
        result = json.dumps({k: v for k, v in entry.items() if k != 'result'}) if entry else ''
    elif op == 'run-reserve':
        job = json.loads(records['jobs/' + key])
        assert data['source'] == records['jobs/' + key] and not entry
        if data['scheduledFor']:
            assert data['scheduledFor'] == job['next'] <= data['time'] < data['next']
            records['jobs/' + key] = json.dumps(dict(job, next=data['next']))
        else:
            assert job['next'] == data['next']
        entry = dict(id=key, title=job.get('title', key), executable=job.get('executable', ''),
                     time=data['time'], next=data['next'], scheduledFor=data['scheduledFor'],
                     phase='reserved', runId=uuid4().hex)
        records[slot] = json.dumps(entry)
        result = json.dumps({**entry, **server.substitute})
    elif not entry or data['runId'] != entry['runId']:
        result = 'stale'
    elif op == 'run-record':
        changed = dict(entry, phase='recorded', ok=data['ok'], result=data['result'])
        assert entry['phase'] == 'reserved' or entry == changed
        records[slot] = json.dumps(changed)
        result = 'recorded'
    elif op == 'run-publish':
        assert data['phase'] == entry.pop('phase')
        if data['phase'] == 'reserved':
            assert data['recovered']
            entry.update(ok=False, result='Outcome unknown', status='unknown')
        else:
            entry['status'] = 'success' if entry['ok'] else 'failed'
        entry['recovered'] = data['recovered']
        row = dict(content=entry['result'], role='assistant' if entry['ok'] else 'error', runId=entry['runId'])
        records[session] = records.get(session, '') + json.dumps(row) + '\n'
        records['jobs'] = records.get('jobs', '') + json.dumps(entry) + '\n'
        del records[slot]
        result = 'published'
    else:
        raise AssertionError(op)
    if server.after == op:
        return refuse()
    handler.respond({'value': result})
