import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  cleanCache,
  inspectCache,
  isKnownCacheEntry,
  pruneHtmlGenerations,
  unknownHtmlEntries
} from '../lib/cache-info.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-info-'))
  fs.writeFileSync(path.join(root, 'transform-cache.json.gz'), 'abc')
  fs.mkdirSync(path.join(root, 'html', '1111111111111111'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', '1111111111111111', 'a.html'), '12345')
  fs.mkdirSync(path.join(root, 'html', '2222222222222222'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', '2222222222222222', 'b.html'), '1234567')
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
  assert.equal(stats.htmlGenerationBytes['1111111111111111'], 5)
  assert.equal(stats.htmlGenerationBytes['2222222222222222'], 7)
  assert.equal(stats.groups['transform-cache.json.gz'].files, 1)
  assert.equal(stats.groups.html.files, 2)
})

test('inspectCache does not pollute prototypes from cache file names', () => {
  const root = fixture()
  fs.writeFileSync(path.join(root, '__proto__'), 'x')
  const stats = inspectCache(root)
  assert.equal({}.files, undefined)
  assert.equal(stats.groups['__proto__'].files, 1)
})

test('pruneHtmlGenerations keeps the newest generations and other cache files', () => {
  const root = fixture()
  const old = new Date('2020-01-01T00:00:00Z')
  const recent = new Date('2020-01-02T00:00:00Z')
  fs.utimesSync(path.join(root, 'html', '1111111111111111', 'a.html'), old, old)
  fs.utimesSync(path.join(root, 'html', '2222222222222222', 'b.html'), recent, recent)

  const result = pruneHtmlGenerations(root, { keep: 1 })
  assert.equal(result.removed, 1)
  assert.deepEqual(result.generations, ['1111111111111111'])
  assert.equal(result.files, 1)
  assert.equal(result.bytes, 5)
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), false)
  assert.equal(fs.existsSync(path.join(root, 'html', '2222222222222222')), true)
  assert.equal(fs.existsSync(path.join(root, 'transform-cache.json.gz')), true)
})

test('pruneHtmlGenerations always protects the current generation', () => {
  const root = fixture()
  const old = new Date('2020-01-01T00:00:00Z')
  const recent = new Date('2020-01-02T00:00:00Z')
  fs.utimesSync(path.join(root, 'html', '1111111111111111', 'a.html'), old, old)
  fs.utimesSync(path.join(root, 'html', '2222222222222222', 'b.html'), recent, recent)

  const result = pruneHtmlGenerations(root, { keep: 1, currentFp: '1111111111111111' })
  assert.equal(result.removed, 1)
  assert.deepEqual(result.generations, ['2222222222222222'])
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), true)
  assert.equal(fs.existsSync(path.join(root, 'html', '2222222222222222')), false)
})

test('pruneHtmlGenerations protects a current generation passed as a full fingerprint', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-info-'))
  const current = '0123456789abcdef'
  fs.mkdirSync(path.join(root, 'html', current), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', current, 'current.html'), 'new')
  fs.mkdirSync(path.join(root, 'html', 'fedcba9876543210'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', 'fedcba9876543210', 'old.html'), 'old')
  const old = new Date('2020-01-01T00:00:00Z')
  const recent = new Date('2020-01-02T00:00:00Z')
  fs.utimesSync(path.join(root, 'html', current, 'current.html'), old, old)
  fs.utimesSync(path.join(root, 'html', 'fedcba9876543210', 'old.html'), recent, recent)

  // Automatic pruning gets the full 64-character fingerprint, while the
  // cache directory is named after its first 16 characters.
  const result = pruneHtmlGenerations(root, {
    keep: 1,
    currentFp: `${current}${'a'.repeat(48)}`
  })
  assert.equal(result.removed, 1)
  assert.equal(fs.existsSync(path.join(root, 'html', current)), true)
  assert.equal(fs.existsSync(path.join(root, 'html', 'fedcba9876543210')), false)
})

test('pruneHtmlGenerations protects a current fingerprint with a trailing slash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-info-'))
  const current = '0123456789abcdef'
  fs.mkdirSync(path.join(root, 'html', current), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', current, 'current.html'), 'new')
  fs.mkdirSync(path.join(root, 'html', 'fedcba9876543210'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', 'fedcba9876543210', 'old.html'), 'old')

  const result = pruneHtmlGenerations(root, {
    keep: 1,
    currentFp: `${current}${'a'.repeat(48)}/`
  })

  assert.equal(result.removed, 1)
  assert.equal(fs.existsSync(path.join(root, 'html', current)), true)
  assert.equal(fs.existsSync(path.join(root, 'html', 'fedcba9876543210')), false)
})

test('pruneHtmlGenerations with keep 0 removes every HTML generation', () => {
  const root = fixture()
  const result = pruneHtmlGenerations(root, { keep: 0 })
  assert.equal(result.removed, 2)
  assert.equal(result.files, 2)
  assert.equal(result.bytes, 12)
  assert.equal(fs.existsSync(path.join(root, 'html')), true)
  assert.equal(fs.existsSync(path.join(root, 'transform-cache.json.gz')), true)
})

test('pruneHtmlGenerations leaves unknown entries inside html alone', () => {
  const root = fixture()
  fs.mkdirSync(path.join(root, 'html', 'notes'))
  fs.writeFileSync(path.join(root, 'html', 'notes', 'keep.txt'), 'keep')
  const result = pruneHtmlGenerations(root, { keep: 0 })
  assert.equal(result.removed, 2)
  assert.equal(fs.existsSync(path.join(root, 'html', 'notes', 'keep.txt')), true)
})

test('unknownHtmlEntries reports names that are not cache generations', () => {
  const root = fixture()
  assert.deepEqual(unknownHtmlEntries(root), [])
  fs.mkdirSync(path.join(root, 'html', 'notes'))
  fs.writeFileSync(path.join(root, 'html', 'keep.txt'), 'keep')
  assert.deepEqual(unknownHtmlEntries(root).sort(), ['keep.txt', 'notes'])
  assert.deepEqual(inspectCache(root).unknownHtml.sort(), ['keep.txt', 'notes'])
})

test('pruneHtmlGenerations can report a dry run without deleting', () => {
  const root = fixture()
  const result = pruneHtmlGenerations(root, { keep: 0, dryRun: true })
  assert.equal(result.removed, 2)
  assert.equal(result.files, 2)
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), true)
  assert.equal(fs.existsSync(path.join(root, 'html', '2222222222222222')), true)
})

test('pruneHtmlGenerations does not follow a symlinked html root', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-symlink-'))
  const external = path.join(root, 'external-html')
  fs.mkdirSync(path.join(external, '1111111111111111'), { recursive: true })
  fs.writeFileSync(path.join(external, '1111111111111111', 'a.html'), 'keep')
  const htmlRoot = path.join(root, 'html')
  try {
    fs.symlinkSync(external, htmlRoot, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    t.skip('symlinks are unavailable')
    return
  }
  const result = pruneHtmlGenerations(root, { keep: 0 })
  assert.equal(result.removed, 0)
  assert.equal(fs.existsSync(path.join(external, '1111111111111111', 'a.html')), true)
})

test('cleanCache refuses a symlinked html root', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-clean-symlink-'))
  const external = path.join(root, 'external-html')
  fs.mkdirSync(path.join(external, '1111111111111111'), { recursive: true })
  fs.writeFileSync(path.join(external, '1111111111111111', 'a.html'), 'keep')
  const htmlRoot = path.join(root, 'html')
  try {
    fs.symlinkSync(external, htmlRoot, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    t.skip('symlinks are unavailable')
    return
  }
  assert.throws(() => cleanCache(root, { htmlOnly: true }), /symbolic link/)
  assert.equal(fs.existsSync(path.join(external, '1111111111111111', 'a.html')), true)
})

test('cleanCache refuses an unknown empty directory unless forced', () => {
  const root = fixture()
  fs.mkdirSync(path.join(root, 'empty-user-folder'))
  assert.throws(() => cleanCache(root), /non-cache entries/)
  assert.equal(fs.existsSync(path.join(root, 'empty-user-folder')), true)
  assert.equal(cleanCache(root, { force: true }).removed, true)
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

test('cleanCache --html-only refuses unknown entries unless forced', () => {
  const root = fixture()
  fs.writeFileSync(path.join(root, 'html', 'keep.txt'), 'not cache')
  assert.throws(() => cleanCache(root, { htmlOnly: true }), /non-cache entries/)
  assert.equal(fs.existsSync(path.join(root, 'html', 'keep.txt')), true)
  assert.equal(cleanCache(root, { htmlOnly: true, force: true }).removed, true)
  assert.equal(fs.existsSync(path.join(root, 'html')), false)
})

test('cleanCache removes the whole cache and handles a missing directory', () => {
  const root = fixture()
  assert.equal(cleanCache(root).removed, true)
  assert.equal(fs.existsSync(root), false)
  assert.equal(cleanCache(root).removed, false)
})

test('cache entry detection accepts known files and rejects arbitrary temp files', () => {
  assert.equal(isKnownCacheEntry('html'), true)
  assert.equal(isKnownCacheEntry('transform-cache.json.gz'), true)
  assert.equal(isKnownCacheEntry('transform-cache.json.gz.123.tmp'), true)
  assert.equal(isKnownCacheEntry('transform-cache.json.gz.dirty'), true)
  assert.equal(isKnownCacheEntry('search-index.v2.meta.json.42.tmp'), true)
  assert.equal(isKnownCacheEntry('page-costs.json'), true)
  assert.equal(isKnownCacheEntry('notes.tmp'), false)
  assert.equal(isKnownCacheEntry('keep.txt'), false)
})

test('cleanCache accepts the dirty marker written by shard workers', () => {
  const root = fixture()
  fs.writeFileSync(path.join(root, 'transform-cache.json.gz.dirty'), '1')
  assert.equal(cleanCache(root).removed, true)
  assert.equal(fs.existsSync(root), false)
})

test('cleanCache refuses a path that is a file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-cache-file-'))
  const file = path.join(root, 'not-a-cache')
  fs.writeFileSync(file, 'keep me')
  assert.throws(() => cleanCache(file), /non-directory/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep me')
})
