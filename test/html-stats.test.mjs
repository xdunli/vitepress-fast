import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { collectHtmlStats, readHtmlStats, writeHtmlStats } from '../lib/html-stats.mjs'

test('writes and reads one worker stats file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-html-stats-'))
  const file = path.join(root, 'nested', 'html-stats-0.json')
  assert.deepEqual(writeHtmlStats(file, { hits: 2, misses: 1, saves: -3 }), {
    hits: 2,
    misses: 1,
    saves: 0
  })
  assert.deepEqual(readHtmlStats(file), { hits: 2, misses: 1, saves: 0, workers: 0 })
})

test('collects only stats files and tolerates broken entries', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-html-stats-'))
  writeHtmlStats(path.join(root, 'html-stats-0.json'), { hits: 2, misses: 1, saves: 1 })
  writeHtmlStats(path.join(root, 'html-stats-1.json'), { hits: 3, misses: 4, saves: 0 })
  fs.writeFileSync(path.join(root, 'html-stats-broken.json'), '{')
  fs.writeFileSync(path.join(root, 'other.json'), '{"hits":999}')
  assert.deepEqual(collectHtmlStats(root), { hits: 5, misses: 5, saves: 1, workers: 2 })
  assert.equal(readHtmlStats(path.join(root, 'missing.json')), null)
})

test('a failed stats write removes its temporary file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-html-stats-'))
  const target = path.join(root, 'already-a-directory')
  fs.mkdirSync(target)
  assert.throws(() => writeHtmlStats(target, { hits: 1 }))
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.endsWith('.tmp')),
    []
  )
})
