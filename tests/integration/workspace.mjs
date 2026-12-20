import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'

export async function testWorkspace(root, other, operator, tools) {
  const { testProject } = await import('../project.mjs')
  await testProject(root, other, operator, tools)
  assert.equal(await root('chat', { input: '/list .' }), await root('chat', { input: '/list' }))
  for (const path of ['..', '.hidden', '/', 'link']) {
    await assert.rejects(root('chat', { input: '/list ' + path }))
  }
  assert.equal(await root('chat', { input: '/search text.txt hello' }), '1: HELLO\n')
  assert.match(process.env.RATCHET_WORK, /\/build\/test_[0-9a-f]{16}\/workspace$/)
  const tempLog = process.env.RATCHET_WORK + '/service.log'
  const log = input => writeFileSync(tempLog, input)
  log('routine entry\n'.repeat(6500) + 'INC-2049 restored\n')
  assert.equal(await operator('chat', { input: '/search service.log inc-2049' }), '6501: INC-2049 restored\n')
  await assert.rejects(root('chat', { input: '/read service.log' }), /65536/)
  assert.match(await root('chat', { input: '/search service.log routine' }), /truncated at line/)
  await assert.rejects(root('chat', { input: '/search link secret' }), /link/)
  await assert.rejects(other('chat', { input: '/search service.log inc' }))
  log('é'.repeat(2097152) + 'x')
  await assert.rejects(root('chat', { input: '/search service.log x' }), /4 MiB/)
  unlinkSync(tempLog)
  console.log('PASS  bounded local log search beyond the read window and across tenants')
  const table = process.env.RATCHET_WORK + '/ledger.csv'
  const tableQuery = input => operator('chat', { input })
  writeFileSync(table, '\uFEFFid,status,price,age\r\nA,paid,1830,14\r\nB,void,740,5\r\nC,paid,207,15\r\nD,paid,1500,2\r\n')
  assert.equal(await tableQuery('/sum_csv ledger.csv price status=paid'), '3537')
  assert.equal(await tableQuery('/sum_csv ledger.csv price'), '4277')
  assert.equal(await tableQuery('/sum_csv ledger.csv price status=other'), '0')
  assert.equal(await tableQuery('/select_csv ledger.csv id status=paid,age<=14'), 'A,D')
  assert.equal(await tableQuery('/select_csv ledger.csv id age>=14'), 'A,C')
  assert.equal(await tableQuery('/select_csv ledger.csv id paid AND age <= 14'), 'A,D')
  assert.equal(await tableQuery('/sum_csv ledger.csv price age>=2 AND paid'), '3537')
  await assert.rejects(tableQuery('/select_csv ledger.csv id unknown'), /Specify column/)
  assert.equal(await tableQuery('/select_csv ledger.csv id age<14'), 'B,D')
  assert.equal(await tableQuery('/select_csv ledger.csv id age > 14'), 'C')
  assert.equal(await tableQuery('/sum_csv ledger.csv price paid AND age < 14'), '1500')
  assert.equal(await tableQuery('/select_csv ledger.csv id age>2,age<15'), 'A,B')
  assert.equal(await tableQuery('/select_csv ledger.csv id age>14,age<15'), 'No results')
  for (const invalid of ['age<', 'age>bad', 'age<-1', 'age<1.5', 'age<<12', 'age<>12', 'age>18446744073709551616'])
    await assert.rejects(tableQuery('/select_csv ledger.csv id ' + invalid), /integer/)
  await assert.rejects(tableQuery('/select_csv ledger.csv id unknown<2'), /Unknown CSV/)
  await assert.rejects(tableQuery('/select_csv ledger.csv id ' + Array(17).fill('age<20').join(',')), /up to 16/)
  assert.equal(await tableQuery('/select_csv ledger.csv id age<=14,age>=14'), 'A')
  await assert.rejects(tableQuery('/select_csv ledger.csv id missing=yes'), /Unknown CSV/)
  await assert.rejects(tableQuery('/select_csv ledger.csv id age<=bad'), /integer/)
  await assert.rejects(tableQuery('/sum_csv link price'), /link/)
  await assert.rejects(other('chat', { input: '/sum_csv ledger.csv price' }))
  await root('permissions', { tools: 'search' })
  await assert.rejects(tableQuery('/sum_csv ledger.csv price'), /disabled/)
  await assert.rejects(tableQuery('/select_csv ledger.csv id age<8'), /disabled/)
  await assert.rejects(tableQuery('/select_csv ledger.csv id'), /disabled/)
  await root('permissions', { tools })
  for (const [csv, reason] of [
    ['price\n18446744073709551615\n1', /overflow/],
    ['price\n1\n-2', /integer/],
    ['price\n"1"', /quoted/],
    ['price,price\n1,2', /unique/],
    ['price\n42,1', /field count/],
  ]) {
    writeFileSync(table, csv)
    await assert.rejects(tableQuery('/sum_csv ledger.csv price'), reason)
  }
  writeFileSync(table, 'id,status,price\nA,open,3\nopen,closed,6')
  await assert.rejects(tableQuery('/select_csv ledger.csv id open'), /Ambiguous/)
  assert.equal(await tableQuery('/select_csv ledger.csv id status=open'), 'A')
  writeFileSync(table, 'id,value\nzero,0\none,1\nmax,18446744073709551615')
  assert.equal(await tableQuery('/select_csv ledger.csv id value<0'), 'No results')
  assert.equal(await tableQuery('/select_csv ledger.csv id value>18446744073709551615'), 'No results')
  assert.equal(await tableQuery('/select_csv ledger.csv id value>0'), 'one,max')
  assert.equal(await tableQuery('/select_csv ledger.csv id value<18446744073709551615'), 'zero,one')
  writeFileSync(table, 'id,value\nfirst,3\nsecond,not-a-number')
  await assert.rejects(tableQuery('/select_csv ledger.csv id id=first,value>2'), /integer/)
  writeFileSync(table, 'id,note\nfirst,a<b\nsecond,x>y=z')
  assert.equal(await tableQuery('/select_csv ledger.csv id note=a<b'), 'first')
  assert.equal(await tableQuery('/select_csv ledger.csv id note=x>y=z'), 'second')
  unlinkSync(table)
  console.log('PASS  exact CSV totals, strict and inclusive ranges, malformed rows, overflow and read permission')

  // Independently check all four comparisons at unsigned boundaries and at
  // the points where a 32-bit integer or a JavaScript Number loses precision.
  {
    const bounds = [0n, 1n, 2n, 13n, 14n, 2n ** 32n - 1n, 2n ** 32n, 2n ** 53n - 1n,
      2n ** 53n, 2n ** 53n + 1n, 2n ** 64n - 2n, 2n ** 64n - 1n]
    const rows = [...bounds, ...bounds.toReversed()].map((stock, i) => ({
      stock, item: 'P' + (537 - i * 7), region: i % 2 ? 'X' : 'Y', price: 1n + BigInt(i * 11),
    }))
    const records = rows.map(r => [r.item, r.stock, r.region, r.price].join(','))
    const csv = ['item,stock,region,price', ...records, ''].join('\r\n')
    writeFileSync(table, csv, { flag: 'wx' })
    const comparisons = {
      '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
    }
    for (const bound of bounds) {
      for (const [sign, matches] of Object.entries(comparisons)) {
        for (const [region, filter] of [['X', `region=X,stock${sign}${bound}`], ['Y', `stock ${sign} ${bound} AND Y`]]) {
          const selected = rows.filter(r => r.region === region && matches(r.stock, bound))
          const codes = selected.map(r => r.item).join(',') || 'No results'
          const total = selected.reduce((sum, r) => sum + r.price, 0n)
          assert.equal(await tableQuery('/select_csv ledger.csv item ' + filter), codes, filter)
          assert.equal(await tableQuery('/sum_csv ledger.csv price ' + filter), String(total), filter)
        }
      }
    }
    assert.equal(readFileSync(table, 'utf8'), csv)
    unlinkSync(table)
    console.log('PASS  CSV selections and totals match a BigInt reference across 192 boundary queries')
  }

  assert.equal(await operator('chat', { input: '/read text.txt' }), 'HELLO')
  await assert.rejects(other('chat', { input: '/read text.txt' }))
  assert.ok((await root('state')).sessions.length)
  assert.equal((await other('state')).skills.length, 0)
}
