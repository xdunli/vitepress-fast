import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { cacheDirFor, cacheReadPath, cacheWritePath } from '../lib/cache-dir.mjs'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-'))
}

test('default cache lives under node_modules/.cache', () => {
  const cwd = tempDir()
  assert.equal(cacheDirFor(cwd, {}), path.join(cwd, 'node_modules', '.cache', 'vitepress-fast'))
  assert.equal(
    cacheWritePath(cwd, 'x.json', {}),
    path.join(cwd, 'node_modules', '.cache', 'vitepress-fast', 'x.json')
  )
})

test('VITEPRESS_FAST_CACHE_DIR overrides the default', () => {
  const cwd = tempDir()
  assert.equal(cacheDirFor(cwd, { VITEPRESS_FAST_CACHE_DIR: '.cache/custom' }), path.join(cwd, '.cache', 'custom'))
  const abs = path.join(cwd, 'elsewhere')
  assert.equal(cacheDirFor(cwd, { VITEPRESS_FAST_CACHE_DIR: abs }), abs)
})

test('reads fall back to the legacy package cache once', () => {
  const cwd = tempDir()
  const legacy = tempDir()
  fs.writeFileSync(path.join(legacy, 'old.json'), '{}')
  assert.equal(cacheReadPath(cwd, 'old.json', {}, legacy), path.join(legacy, 'old.json'))
})

test('a file in the new location wins over the legacy one', () => {
  const cwd = tempDir()
  const legacy = tempDir()
  fs.writeFileSync(path.join(legacy, 'same.json'), 'legacy')
  const current = cacheWritePath(cwd, 'same.json', {})
  fs.mkdirSync(path.dirname(current), { recursive: true })
  fs.writeFileSync(current, 'current')
  assert.equal(cacheReadPath(cwd, 'same.json', {}, legacy), current)
})

test('missing files resolve to the future write path', () => {
  const cwd = tempDir()
  const legacy = tempDir()
  assert.equal(cacheReadPath(cwd, 'none.json', {}, legacy), cacheWritePath(cwd, 'none.json', {}))
})
