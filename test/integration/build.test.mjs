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

  // The search index now lives outside the package, so a second run can reuse
  // it even if node_modules was replaced by a clean install.
  assert.ok(fs.existsSync(path.join(cache, 'search-index.json')))
})
