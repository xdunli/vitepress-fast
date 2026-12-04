import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadTransformCache, saveTransformCache } from '../lib/transform-cache.mjs'

function tempFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-tc-')), 'cache.json.gz')
}

test('the transform cache round-trips entries', () => {
  const file = tempFile()
  const entries = new Map([
    ['a', { md: 'a' }],
    ['b', { md: 'b' }]
  ])
  saveTransformCache(file, 'fp', entries)
  const loaded = loadTransformCache(file, 'fp')
  assert.equal(loaded.loaded, true)
  assert.deepEqual(Object.fromEntries(loaded.entries), Object.fromEntries(entries))
})

test('a different fingerprint invalidates the cache', () => {
  const file = tempFile()
  saveTransformCache(file, 'fp1', new Map([['a', { md: 'a' }]]))
  const loaded = loadTransformCache(file, 'fp2')
  assert.equal(loaded.loaded, false)
  assert.equal(loaded.entries.size, 0)
})

test('the entry cap keeps the newest entries', () => {
  const file = tempFile()
  const entries = new Map([
    ['old', { md: '1' }],
    ['middle', { md: '2' }],
    ['new', { md: '3' }]
  ])
  const result = saveTransformCache(file, 'fp', entries, 2)
  assert.equal(result.entries, 2)
  const loaded = loadTransformCache(file, 'fp')
  assert.deepEqual([...loaded.entries.keys()], ['middle', 'new'])
})

test('a failed save removes its temporary file', () => {
  const file = tempFile()
  // Renaming a file over a non-empty directory fails after the temp file is
  // written, which is the path that used to leave *.tmp entries behind.
  fs.mkdirSync(file, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    assert.equal(saveTransformCache(file, 'fp', new Map([['a', { md: 'a' }]])), null)
    assert.equal(fs.existsSync(tmp), false)
  } finally {
    fs.rmSync(file, { recursive: true, force: true })
  }
})
