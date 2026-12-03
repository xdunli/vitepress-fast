import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { mergeShards, rewriteInlineHashMap } from '../shard-merge.mjs'

function page(html) {
  return `<!DOCTYPE html><html><head></head><body>${html}<script>window.__VP_HASH_MAP__=JSON.parse("{\\"own.md\\":\\"aaaa\\"}");</script></body></html>`
}

function literalMap(html) {
  const m = /window\.__VP_HASH_MAP__=JSON\.parse\(("(?:\\.|[^"\\])*")\)/.exec(html)
  assert.ok(m, 'no inline hash map')
  return JSON.parse(JSON.parse(m[1]))
}

test('rewriteInlineHashMap replaces the escaped literal', () => {
  const out = rewriteInlineHashMap(page('x'), '{"a.md":"1","b.md":"2"}')
  assert.ok(out)
  assert.deepEqual(literalMap(out), { 'a.md': '1', 'b.md': '2' })
})

test('rewriteInlineHashMap leaves pages without a map alone', () => {
  assert.equal(rewriteInlineHashMap('<html></html>', '{}'), null)
})

test('mergeShards unions the hash map into every page', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-merge-'))
  const shards = [0, 1].map((i) => {
    const dir = path.join(root, `s${i}`)
    fs.mkdirSync(path.join(dir, 'dist', 'assets'), { recursive: true })
    const pageName = i === 0 ? 'index.html' : 'guide/page.html'
    fs.mkdirSync(path.dirname(path.join(dir, 'dist', pageName)), { recursive: true })
    fs.writeFileSync(path.join(dir, 'dist', pageName), page(`page-${i}`))
    fs.writeFileSync(
      path.join(dir, 'dist', 'hashmap.json'),
      JSON.stringify(i === 0 ? { 'index.md': 'aaaa' } : { 'guide/page.md': 'bbbb' })
    )
    fs.writeFileSync(path.join(dir, 'dist', '404.html'), page(`404-${i}`))
    return dir
  })

  const out = path.join(root, 'out')
  const result = await mergeShards(shards, out, () => {})
  assert.equal(result.pages, 2)
  for (const rel of ['index.html', 'guide/page.html', '404.html']) {
    assert.ok(fs.existsSync(path.join(out, rel)), `${rel} missing`)
  }
  const merged = literalMap(fs.readFileSync(path.join(out, 'index.html'), 'utf8'))
  assert.deepEqual(merged, { 'index.md': 'aaaa', 'guide/page.md': 'bbbb' })
})
