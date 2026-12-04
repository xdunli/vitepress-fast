import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { writeBuildReport } from '../lib/report.mjs'

test('writeBuildReport creates parent directories and adds finishedAt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-report-'))
  const file = path.join(dir, 'nested', 'report.json')
  assert.equal(writeBuildReport(file, { ok: true, mode: 'sharded' }), true)
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(data.ok, true)
  assert.equal(data.mode, 'sharded')
  assert.ok(data.finishedAt)
})

test('writeBuildReport is a no-op without a path', () => {
  assert.equal(writeBuildReport('', { ok: true }), false)
})

test('a failed report write leaves no temporary file behind', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-report-fail-'))
  const target = path.join(dir, 'report.json')
  fs.mkdirSync(target)
  assert.equal(writeBuildReport(target, { ok: true }), false)
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    []
  )
})
