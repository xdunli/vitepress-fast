import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createServer } from '../serve.mjs'

async function withServer(fn, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-serve-'))
  fs.writeFileSync(path.join(root, 'index.html'), 'hello world')
  fs.writeFileSync(path.join(root, '404.html'), 'missing page')
  fs.mkdirSync(path.join(root, 'guide'), { recursive: true })
  fs.writeFileSync(path.join(root, 'guide', 'index.html'), 'guide index')
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(root, 'assets', 'a.txt'), '0123456789')
  const server = createServer(root, options)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await fn(base, root)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('serves a page and its directory index', async () => {
  await withServer(async (base) => {
    const home = await fetch(`${base}/`)
    assert.equal(home.status, 200)
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(await home.text(), 'hello world')
    const guide = await fetch(`${base}/guide/`)
    assert.equal(await guide.text(), 'guide index')
  })
})

test('refuses a serve root that is not a directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-serve-file-'))
  const file = path.join(root, 'dist.html')
  fs.writeFileSync(file, 'not a directory')
  assert.throws(() => createServer(file), /not a directory/)
  assert.throws(() => createServer(path.join(root, 'missing')), /not a directory/)
})

test('does not serve files through a symlinked directory outside root', async (t) => {
  await withServer(async (base, root) => {
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-serve-external-'))
    fs.writeFileSync(path.join(external, 'secret.txt'), 'secret')
    try {
      fs.symlinkSync(external, path.join(root, 'link'), 'junction')
    } catch {
      t.skip('directory symlinks are unavailable')
      return
    }
    const res = await fetch(`${base}/link/secret.txt`)
    assert.equal(res.status, 404)
  })
})

test('HEAD returns the length without a body', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/`, { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-length'), '11')
    assert.equal(await res.text(), '')
  })
})

test('returns 304 for a matching ETag', async () => {
  await withServer(async (base) => {
    const first = await fetch(`${base}/`)
    const etag = first.headers.get('etag')
    assert.ok(etag)
    assert.ok(first.headers.get('last-modified'))
    const second = await fetch(`${base}/`, { headers: { 'if-none-match': etag } })
    assert.equal(second.status, 304)
    assert.equal(await second.text(), '')
    assert.equal(second.headers.get('etag'), etag)
  })
})

test('returns 304 for If-Modified-Since', async () => {
  await withServer(async (base) => {
    const first = await fetch(`${base}/`)
    const lastModified = first.headers.get('last-modified')
    assert.ok(lastModified)
    const res = await fetch(`${base}/`, {
      headers: { 'if-modified-since': lastModified }
    })
    assert.equal(res.status, 304)
    assert.equal(await res.text(), '')
    assert.equal(res.headers.get('last-modified'), lastModified)
  })
})

test('supports closed and suffix byte ranges', async () => {
  await withServer(async (base) => {
    const part = await fetch(`${base}/assets/a.txt`, { headers: { range: 'bytes=2-5' } })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10')
    assert.equal(await part.text(), '2345')

    const tail = await fetch(`${base}/assets/a.txt`, { headers: { range: 'bytes=-3' } })
    assert.equal(tail.status, 206)
    assert.equal(await tail.text(), '789')

    const bad = await fetch(`${base}/assets/a.txt`, { headers: { range: 'bytes=99-' } })
    assert.equal(bad.status, 416)

    const empty = await fetch(`${base}/assets/a.txt`, { headers: { range: 'bytes=-' } })
    assert.equal(empty.status, 416)
    assert.equal(empty.headers.get('content-range'), 'bytes */10')
  })
})

test('redirects a directory to its trailing-slash form', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/guide`, { redirect: 'manual' })
    assert.equal(res.status, 301)
    assert.equal(res.headers.get('location'), '/guide/')
    const withQuery = await fetch(`${base}/guide?x=1`, { redirect: 'manual' })
    assert.equal(withQuery.headers.get('location'), '/guide/?x=1')
  })
})

test('falls back to 404.html and honours a base prefix', async () => {
  await withServer(
    async (base) => {
      const missing = await fetch(`${base}/nope`)
      assert.equal(missing.status, 404)
      assert.equal(await missing.text(), 'missing page')
      const prefixed = await fetch(`${base}/docs/`)
      assert.equal(prefixed.status, 200)
      // `/documents` must not be treated as a prefixed `/docs` path.
      const lookalike = await fetch(`${base}/documents/`)
      assert.equal(lookalike.status, 404)
    },
    { base: '/docs/' }
  )
})

test('base prefix is preserved on directory redirects', async () => {
  await withServer(
    async (base) => {
      const bare = await fetch(`${base}/docs?x=1`, { redirect: 'manual' })
      assert.equal(bare.status, 301)
      assert.equal(bare.headers.get('location'), '/docs/?x=1')
      const nested = await fetch(`${base}/docs/guide`, { redirect: 'manual' })
      assert.equal(nested.status, 301)
      assert.equal(nested.headers.get('location'), '/docs/guide/')
    },
    { base: '/docs/' }
  )
})

test('a base without a leading slash is normalized', async () => {
  await withServer(
    async (base) => {
      const prefixed = await fetch(`${base}/docs/`)
      assert.equal(prefixed.status, 200)
      assert.equal(await prefixed.text(), 'hello world')
    },
    { base: 'docs/' }
  )
})

test('non-GET/HEAD methods are rejected', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/`, { method: 'POST' })
    assert.equal(res.status, 405)
    assert.equal(res.headers.get('allow'), 'GET, HEAD')
  })
})
