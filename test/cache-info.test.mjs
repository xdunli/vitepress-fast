import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { cleanCache, inspectCache } from '../lib/cache-info.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-info-'))
  fs.writeFileSync(path.join(root, 'transform-cache.json.gz'), 'abc')
  fs.mkdirSync(path.join(root, 'html', 'fp1'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', 'fp1', 'a.html'), '12345')
  fs.mkdirSync(path.join(root, 'html', 'fp2'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', 'fp2', 'b.html'), '1234567')
  return root
}

test('inspectCache reports sizes, html generations and groups', () => {
  const root = fixture()
  const stats = inspectCache(root)
  assert.equal(stats.exists, true)
  assert.equal(stats.files, 3)
  assert.equal(stats.bytes, 15)
  assert.equal(stats.htmlFiles, 2)
  assert.equal(stats.htmlBytes, 12)
  assert.equal(stats.htmlGenerations, 2)
  assert.equal(stats.htmlGenerationBytes.fp1, 5)
  assert.equal(stats.htmlGenerationBytes.fp2, 7)
  assert.equal(stats.groups['transform-cache.json.gz'].files, 1)
  assert.equal(stats.groups.html.files, 2)
})

test('cleanCache --html-only keeps the rest of the cache', () => {
  const root = fixture()
  const result = cleanCache(root, { htmlOnly: true })
  assert.equal(result.removed, true)
  assert.equal(result.files, 2)
  assert.equal(result.bytes, 12)
  assert.equal(fs.existsSync(path.join(root, 'html')), false)
  assert.equal(fs.existsSync(path.join(root, 'transform-cache.json.gz')), true)
})

test('cleanCache removes the whole cache and handles a missing directory', () => {
  const root = fixture()
  assert.equal(cleanCache(root).removed, true)
  assert.equal(fs.existsSync(root), false)
  assert.equal(cleanCache(root).removed, false)
})

test('cleanCache refuses a path that is a file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-file-'))
  const file = path.join(root, 'not-a-cache')
  fs.writeFileSync(file, 'keep me')
  assert.throws(() => cleanCache(file), /non-directory/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep me')
})
