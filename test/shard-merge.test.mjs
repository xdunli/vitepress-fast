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

test('rewriteInlineHashMap does not treat page keys as replace patterns', () => {
  const hashmap = JSON.stringify({ 'a$&b.md': '1', "c$'d.md": '2', 'e$`f.md': '3' })
  const out = rewriteInlineHashMap(page('x'), hashmap)
  assert.ok(out)
  assert.deepEqual(literalMap(out), JSON.parse(hashmap))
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

test('a __proto__ page key stays an own hash-map key', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-merge-proto-'))
  const shard = path.join(root, 's0')
  fs.mkdirSync(path.join(shard, 'dist', 'assets'), { recursive: true })
  fs.writeFileSync(path.join(shard, 'dist', 'index.html'), page('home'))
  fs.writeFileSync(path.join(shard, 'dist', 'hashmap.json'), '{"__proto__":"evil"}')

  const out = path.join(root, 'out')
  const result = await mergeShards([shard], out, () => {})
  assert.equal(result.pages, 1)
  const data = JSON.parse(fs.readFileSync(path.join(out, 'hashmap.json'), 'utf8'))
  assert.equal(Object.prototype.hasOwnProperty.call(data, '__proto__'), true)
  assert.equal(data['__proto__'], 'evil')
  assert.equal({}.evil, undefined)
})

test('a 404 from a later shard is kept when the first shard has none', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-merge-404-'))
  const shards = [0, 1].map((i) => {
    const dir = path.join(root, `s${i}`)
    fs.mkdirSync(path.join(dir, 'dist', 'assets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), page(`page-${i}`))
    fs.writeFileSync(path.join(dir, 'dist', 'hashmap.json'), '{}')
    if (i === 1) fs.writeFileSync(path.join(dir, 'dist', '404.html'), page('not-found'))
    return dir
  })

  const out = path.join(root, 'out')
  await mergeShards(shards, out, () => {})
  assert.equal(fs.readFileSync(path.join(out, '404.html'), 'utf8').includes('not-found'), true)
})
