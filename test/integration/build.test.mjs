import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const cli = path.join(here, '..', '..', 'cli.mjs')
const fixture = path.join(here, '..', 'fixtures', 'site', 'docs')

function run(args, timeout = 300000) {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd: path.join(here, '..', '..'), timeout }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr })
    })
  })
}

function inlineMap(html) {
  const m = /window\.__VP_HASH_MAP__=JSON\.parse\(("(?:\\.|[^"\\])*")\)/.exec(html)
  assert.ok(m, 'inline hash map missing')
  return JSON.parse(JSON.parse(m[1]))
}

test('a parallel build produces a complete, searchable dist', { timeout: 300000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-int-'))
  const out = path.join(tmp, 'dist')
  const cache = path.join(tmp, 'cache')
  const report = path.join(tmp, 'report.json')
  const args = [
    '--root', fixture,
    '--out-dir', out,
    '--workers', '2',
    '--cache-dir', cache,
    '--report', report,
    '--check-links'
  ]

  const first = await run(args)
  assert.equal(first.code, 0, `build failed\n${first.stdout}\n${first.stderr}`)

  assert.ok(fs.existsSync(path.join(out, 'index.html')))
  assert.ok(fs.existsSync(path.join(out, '404.html')))
  const hashmap = JSON.parse(fs.readFileSync(path.join(out, 'hashmap.json'), 'utf8'))
  assert.equal(Object.keys(hashmap).length, 6)

  const page = fs.readFileSync(path.join(out, 'guide', 'advanced.html'), 'utf8')
  assert.deepEqual(Object.keys(inlineMap(page)).sort(), Object.keys(hashmap).sort())

  const searchChunk = fs
    .readdirSync(path.join(out, 'assets', 'chunks'))
    .find((f) => f.startsWith('@localSearchIndexroot'))
  assert.ok(searchChunk, 'root search chunk missing')
  const search = fs.readFileSync(path.join(out, 'assets', 'chunks', searchChunk), 'utf8')
  assert.ok(search.includes('zarquon'), 'visible page missing from search index')
  assert.ok(!search.includes('flibbertigibbett') && !search.includes('flibbertigibbet'), 'search:false page leaked into the index')

  const data = JSON.parse(fs.readFileSync(report, 'utf8'))
  assert.equal(data.ok, true)
  assert.equal(data.mode, 'shared')
  assert.equal(data.pages, 6)
  assert.equal(data.links.broken, 0)
  assert.equal(data.htmlCache, false)
  assert.ok(data.cache.files > 0, 'report should include cache statistics')

  // The search index now lives outside the package, so a second run can reuse
  // it even if node_modules was replaced by a clean install.
  assert.ok(fs.existsSync(path.join(cache, 'search-index.json')))
})

test('the single-process path renders from its HTML cache on a second run', { timeout: 300000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-int-single-'))
  const cache = path.join(tmp, 'cache')
  const out1 = path.join(tmp, 'dist1')
  const out2 = path.join(tmp, 'dist2')
  fs.mkdirSync(path.join(cache, 'html', 'deadbeefdeadbeef'), { recursive: true })
  fs.writeFileSync(path.join(cache, 'html', 'deadbeefdeadbeef', 'old.html'), 'old')
  const base = [
    '--root', fixture,
    '--no-shard',
    '--limit', '2',
    '--workers', '1',
    '--html-cache',
    '--cache-max-html-generations', '1',
    '--no-cache-transforms',
    '--cache-dir', cache
  ]

  const first = await run([...base, '--out-dir', out1])
  assert.equal(first.code, 0, `first build failed\n${first.stdout}\n${first.stderr}`)
  const second = await run([...base, '--out-dir', out2, '--report', path.join(tmp, 'report.json')])
  assert.equal(second.code, 0, `second build failed\n${second.stdout}\n${second.stderr}`)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'report.json'), 'utf8'))
  assert.ok(report.htmlCacheStats.hits >= 2, 'report should include HTML cache hits')
  assert.ok(report.htmlCacheStats.misses >= 0)
  assert.ok(report.htmlCacheStats.hitRate > 0, 'report should include a hit rate')
  assert.equal(report.htmlCacheActive, true)

  const htmlFiles = []
  const walk = (dir, rel = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const next = rel ? path.join(rel, entry.name) : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), next)
      else if (entry.name.endsWith('.html')) htmlFiles.push(next)
    }
  }
  walk(out1)
  assert.ok(htmlFiles.length >= 2)
  const normalize = (text) => text.replace(/Build Time [^<]*/g, 'Build Time X')
  for (const file of htmlFiles) {
    const a = fs.readFileSync(path.join(out1, file), 'utf8')
    const b = fs.readFileSync(path.join(out2, file), 'utf8')
    assert.equal(normalize(b), normalize(a), `cached HTML differs for ${file}`)
  }
  assert.ok(fs.existsSync(path.join(cache, 'html')), 'HTML cache directory missing')
  assert.equal(
    fs.existsSync(path.join(cache, 'html', 'stale-generation')),
    false,
    'stale HTML generation should be pruned'
  )
})

test('a snapshot hit still honors --check-links', { timeout: 300000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-int-snapshot-'))
  const snapshot = path.join(tmp, 'snapshot')
  const out1 = path.join(tmp, 'dist1')
  const out2 = path.join(tmp, 'dist2')
  const report = path.join(tmp, 'report.json')
  const base = [
    '--root', fixture,
    '--no-shard',
    '--limit', '2',
    '--no-cache-transforms',
    '--snapshot',
    '--snapshot-dir', snapshot
  ]

  const first = await run([...base, '--out-dir', out1])
  assert.equal(first.code, 0, `snapshot build failed\n${first.stdout}\n${first.stderr}`)
  const indexFile = path.join(out1, 'guide', 'advanced.html')
  const html = fs.readFileSync(indexFile, 'utf8')
  assert.ok(html.includes('</main>'), 'fixture page should have a main element')
  fs.writeFileSync(indexFile, html.replace('</main>', '<a href="/missing-from-snapshot">broken</a></main>'))
  const saved = await run([
    '--root', fixture,
    '--no-shard',
    '--limit', '2',
    '--snapshot-dir', snapshot,
    '--save-snapshot',
    '--out-dir', out1
  ])
  assert.equal(saved.code, 0, `snapshot save failed\n${saved.stdout}\n${saved.stderr}`)

  const hit = await run([...base, '--out-dir', out2, '--check-links', '--report', report])
  assert.equal(hit.code, 1, `snapshot hit should fail link checking\n${hit.stdout}\n${hit.stderr}`)
  const data = JSON.parse(fs.readFileSync(report, 'utf8'))
  assert.equal(data.mode, 'snapshot')
  assert.equal(data.ok, false)
  assert.equal(data.pages, 2)
  assert.ok(data.links.broken >= 1)
})
