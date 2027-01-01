import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

function atomic(args, file) {
  assert.ok(args.includes('-X') && args.includes('-1'), 'Ignore startup files and use one transaction')
  assert.equal(args[args.indexOf('-v') + 1], 'ON_ERROR_STOP=1')
  assert.equal(args[args.indexOf('-f') + 1], file)
}

test('Compose stops before gateway setup and API startup on a failed migration', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ratchet-migration-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  // Restrict PATH to the double and the one utility needed to read the fixture.
  symlinkSync(['/usr/bin/sed', '/bin/sed'].find(existsSync), join(cwd, 'sed'))
  writeFileSync(join(cwd, '.env'), 'RATCHET_GATEWAY_PASSWORD=ab12\n')
  writeFileSync(join(cwd, 'docker'), String.raw`#!/bin/sh
printf '%s\t' "$@"
printf '\n'
case " $* " in *" -f "*) exit "$MIGRATION_EXIT" ;; esac
`, { mode: 0o700 })
  const script = fileURLToPath(new URL('../scripts/db', import.meta.url))
  for (const status of [3, 0]) {
    const result = spawnSync('/bin/sh', [script], { cwd, encoding: 'utf8',
      env: { PATH: cwd, MIGRATION_EXIT: String(status) } })
    assert.equal(result.status, status, result.stderr)
    const calls = result.stdout.trim().split('\n').map(line => line.trim().split('\t'))
    assert.deepEqual(calls.map(args => args[1]), status ? ['up', 'exec'] : ['up', 'exec', 'exec', 'up'])
    assert.equal(calls[0].at(-1), 'db')
    assert.equal(calls.flat().includes('dbapi'), !status)
    const migration = calls[1]
    assert.ok(migration.includes('psql'))
    assert.equal(migration[migration.indexOf('-e') + 1], 'PGOPTIONS=-c lock_timeout=5s')
    atomic(migration.slice(migration.indexOf('psql') + 1), '/docker-entrypoint-initdb.d/ratchet.sql')
    if (!status) assert.equal(calls.at(-1).at(-1), 'dbapi')
  }
})

test('Kubernetes migration uses the same transaction and lock timeout', () => {
  const yaml = readFileSync(new URL('../deploy/ratchet.yaml', import.meta.url), 'utf8')
  const init = yaml.split(/\binitContainers:/)[1]?.split(/\bcontainers:/)[0]
  const migrate = init?.match(/^([ \t]*)-\s*name:\s*migrate\b(?:\n\1[ \t]+.*)+/m)?.[0]
  assert.ok(migrate, 'Missing migrate init container')
  assert.match(migrate, /name:\s*PGOPTIONS\s+value:\s*["']?-c\s+lock_timeout=5s\b/)
  const command = migrate.match(/\bexec\s+psql\s+([^'\]]+)/)?.[1]
  assert.ok(command, 'Missing migration command')
  atomic(command.trim().split(/\s+/), '/sql/init.sql')
})
