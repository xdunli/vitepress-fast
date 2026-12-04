import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { makeHtmlCache } from '../lib/html-cache.mjs'

function fixture() {  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-html-cache-'))
  const srcDir = path.join(root, 'docs')
  const outDir = path.join(root, 'dist')
  fs.mkdirSync(srcDir, { recursive: true })
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(srcDir, 'page.md'), '# page')
  const config = {
    srcDir,
    outDir,
    site: { base: '/docs/' },
    rewrites: { map: {}, inv: {} }
  }
  return { root, srcDir, outDir, config }
}

test('cache hit rewrites build-specific URLs and restores social icons', () => {
  const { root, srcDir, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'f'.repeat(64), {
    buildTime: '2026-12-04'
  })
  const html = `<!doctype html><html><head>
<link rel="preload stylesheet" href="/old/assets/style.OLD.css" as="style">
<script type="module" src="/old/assets/app.OLD.js"></script>
<link rel="preload" href="/old/assets/inter-roman-latin.OLD.woff2" as="font" type="font/woff2" crossorigin="">
    <link rel="modulepreload" href="/old/assets/chunks/old.js">
    <link rel="modulepreload" href="/old/assets/chunks/old2.js">
    <script id="check-dark-mode">/* appearance */</script>
</head><body><code>Build Time must stay literal</code><span class="vpi-social-github"></span><footer>Build Time old</footer></body></html>`
  fs.writeFileSync(path.join(outDir, 'page.html'), html)
  cache.save('page.md', config)

  const usedIcons = new Set()
  const pageChunk = {
    type: 'chunk',
    fileName: 'assets/page.NEW.js',
    facadeModuleId: path.join(srcDir, 'page.md'),
    imports: []
  }
  const ctx = {
    result: { output: [pageChunk] },
    appChunk: { fileName: 'assets/app.NEW.js', imports: ['assets/chunks/theme.NEW.js'] },
    cssChunk: { fileName: 'assets/style.NEW.css' },
    metadataScript: { html: '<script src="/docs/assets/metadata.NEW.js"></script>' },
    additionalHeadTags: [['link', { rel: 'preload', href: '/docs/assets/font.NEW.woff2', as: 'font' }]],
    usedIcons
  }
  fs.rmSync(path.join(outDir, 'page.html'))
  assert.equal(cache.apply('page.md', config, ctx), true)
  const out = fs.readFileSync(path.join(outDir, 'page.html'), 'utf8')
  assert.match(out, /\/docs\/assets\/app\.NEW\.js/)
  assert.match(out, /\/docs\/assets\/style\.NEW\.css/)
  assert.match(out, /\/docs\/assets\/font\.NEW\.woff2/)
  assert.match(out, /\/docs\/assets\/chunks\/theme\.NEW\.js/)
  assert.match(out, /\/docs\/assets\/page\.NEW\.lean\.js/)
  assert.match(out, /Build Time 2026-12-04/)
  assert.match(out, /<code>Build Time must stay literal<\/code>/)
  assert.ok(usedIcons.has('github'))
  // The preload block keeps its original position and leaves no blank gaps.
  assert.match(
    out,
    /crossorigin="">\n    <link rel="modulepreload" href="\/docs\/assets\/chunks\/theme\.NEW\.js">\n    <link rel="modulepreload" href="\/docs\/assets\/page\.NEW\.lean\.js">\n    <script id="check-dark-mode">/
  )
  assert.doesNotMatch(out, /\n[ \t]*\n[ \t]*\n/)
})

test('cache hit rewrites URLs under a custom assetsDir', () => {
  const { root, srcDir, outDir, config } = fixture()
  config.assetsDir = 'static'
  config.site.base = '/docs'
  const cache = makeHtmlCache(config, path.join(root, 'cache'), '8'.repeat(64))
  fs.writeFileSync(
    path.join(outDir, 'page.html'),
    `<html><head>
<script type="module" src="/old/static/app.OLD.js"></script>
<link rel="preload stylesheet" href="/old/static/style.OLD.css" as="style">
<link rel="modulepreload" href="/old/static/chunks/old.js">
</head><body></body></html>`
  )
  cache.save('page.md', config)
  const pageChunk = {
    type: 'chunk',
    fileName: 'static/page.NEW.js',
    facadeModuleId: path.join(srcDir, 'page.md'),
    imports: []
  }
  const ctx = {
    result: { output: [pageChunk] },
    appChunk: { fileName: 'static/app.NEW.js', imports: ['static/chunks/theme.NEW.js'] },
    cssChunk: { fileName: 'static/style.NEW.css' }
  }
  fs.rmSync(path.join(outDir, 'page.html'))
  assert.equal(cache.apply('page.md', config, ctx), true)
  const out = fs.readFileSync(path.join(outDir, 'page.html'), 'utf8')
  assert.match(out, /\/docs\/static\/app\.NEW\.js/)
  assert.match(out, /\/docs\/static\/style\.NEW\.css/)
  assert.match(out, /\/docs\/static\/chunks\/theme\.NEW\.js/)
  assert.match(out, /\/docs\/static\/page\.NEW\.lean\.js/)
})

test('cache misses when page source changes and for unknown pages', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'e'.repeat(64))
  fs.writeFileSync(path.join(outDir, 'page.html'), '<html><head></head><body>old</body></html>')
  cache.save('page.md', config)
  assert.equal(cache.apply('page.md', config, {}), true)
  fs.writeFileSync(path.join(config.srcDir, 'page.md'), '# changed')
  assert.equal(cache.apply('page.md', config, {}), false)
  assert.equal(cache.apply('missing.md', config, {}), false)
  assert.deepEqual(cache.stats, { hits: 1, misses: 2, saves: 1 })
})

test('metadata replacement treats dollar signs literally', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'a'.repeat(64))
  fs.writeFileSync(
    path.join(outDir, 'page.html'),
    '<html><head><script src="/old/assets/metadata.abc123.js"></script></head><body></body></html>'
  )
  cache.save('page.md', config)
  const metadata = '<script src="/new/assets/metadata.def456.js">const x = "$& $1"</script>'
  assert.equal(cache.apply('page.md', config, { metadataScript: { html: metadata } }), true)
  assert.match(fs.readFileSync(path.join(outDir, 'page.html'), 'utf8'), /const x = "\$& \$1"/)
})

test('build time replacement treats dollar signs literally', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'b'.repeat(64), {
    buildTime: 'literal $& value'
  })
  fs.writeFileSync(
    path.join(outDir, 'page.html'),
    '<html><body><footer>Build Time old</footer></body></html>'
  )
  cache.save('page.md', config)
  assert.equal(cache.apply('page.md', config, {}), true)
  assert.match(
    fs.readFileSync(path.join(outDir, 'page.html'), 'utf8'),
    /Build Time literal \$& value/
  )
})

test('saving a new revision evicts the older cache entry for the page', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'c'.repeat(64))
  fs.writeFileSync(path.join(outDir, 'page.html'), '<html><body>v1</body></html>')
  cache.save('page.md', config)
  fs.writeFileSync(path.join(config.srcDir, 'page.md'), '# page v2')
  fs.writeFileSync(path.join(outDir, 'page.html'), '<html><body>v2</body></html>')
  cache.save('page.md', config)
  const files = fs.readdirSync(path.join(root, 'cache', 'c'.repeat(16))).filter((f) => f.endsWith('.html'))
  assert.equal(files.length, 1)
  assert.equal(cache.apply('page.md', config, {}), true)
  assert.match(fs.readFileSync(path.join(outDir, 'page.html'), 'utf8'), /v2/)
})

test('a cache hit removes stale revisions for the same page', () => {
  const { root, outDir, config } = fixture()
  const cacheRoot = path.join(root, 'cache', '9'.repeat(16))
  const cache = makeHtmlCache(config, path.join(root, 'cache'), '9'.repeat(64))
  fs.writeFileSync(path.join(outDir, 'page.html'), '<html><body>v1</body></html>')
  cache.save('page.md', config)
  const current = fs.readdirSync(cacheRoot).find((name) => name.endsWith('.html'))
  fs.copyFileSync(
    path.join(cacheRoot, current),
    path.join(cacheRoot, current.replace(/\.[a-f0-9]{16}\.html$/, '.0000000000000000.html'))
  )
  fs.rmSync(path.join(outDir, 'page.html'))
  // A fresh process starts with no filename index, so the hit path must
  // discover and evict the stale revision itself.
  const nextBuild = makeHtmlCache(config, path.join(root, 'cache'), '9'.repeat(64))
  assert.equal(nextBuild.apply('page.md', config, {}), true)
  assert.deepEqual(
    fs.readdirSync(cacheRoot).filter((name) => name.endsWith('.html')),
    [current]
  )
})

test('a truncated cache entry is discarded instead of served', () => {
  const { root, outDir, config } = fixture()
  const cacheRoot = path.join(root, 'cache', 'd'.repeat(16))
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'd'.repeat(64))
  fs.writeFileSync(path.join(outDir, 'page.html'), '<html><head></head><body>ok</body></html>')
  cache.save('page.md', config)
  const file = fs.readdirSync(cacheRoot).find((name) => name.endsWith('.html'))
  assert.ok(file)
  fs.writeFileSync(path.join(cacheRoot, file), '<html><head>')
  assert.equal(cache.apply('page.md', config, {}), false)
  assert.equal(fs.existsSync(path.join(cacheRoot, file)), false)
})

test('an empty page hash map does not wipe a cached map', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'f'.repeat(64))
  fs.writeFileSync(
    path.join(outDir, 'page.html'),
    '<html><head><script>window.__VP_HASH_MAP__=JSON.parse("{\\"old.md\\":\\"aaaa\\"}")</script></head><body></body></html>'
  )
  cache.save('page.md', config)
  fs.rmSync(path.join(outDir, 'page.html'))
  assert.equal(cache.apply('page.md', config, { pageToHashMap: {} }), true)
  const html = fs.readFileSync(path.join(outDir, 'page.html'), 'utf8')
  assert.match(html, /old\.md/)
})

test('a Map usedIcons collector also receives restored icons', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'c'.repeat(64))
  fs.writeFileSync(
    path.join(outDir, 'page.html'),
    '<html><head></head><body><span class="vpi-social-github"></span></body></html>'
  )
  cache.save('page.md', config)
  const usedIcons = new Map()
  assert.equal(cache.apply('page.md', config, { usedIcons }), true)
  assert.equal(usedIcons.has('github'), true)
})

test('a cache hit refreshes the inline page hash map', () => {
  const { root, outDir, config } = fixture()
  const cache = makeHtmlCache(config, path.join(root, 'cache'), 'e'.repeat(64))
  fs.writeFileSync(
    path.join(outDir, 'page.html'),
    '<html><head><script>window.__VP_HASH_MAP__=JSON.parse("{\\"old.md\\":\\"aaaa\\"}")</script></head><body></body></html>'
  )
  cache.save('page.md', config)
  fs.rmSync(path.join(outDir, 'page.html'))

  const pageToHashMap = { 'old.md': 'aaaa', 'new.md': 'bbbb' }
  assert.equal(cache.apply('page.md', config, { pageToHashMap }), true)
  const html = fs.readFileSync(path.join(outDir, 'page.html'), 'utf8')
  const match = /window\.__VP_HASH_MAP__=JSON\.parse\(("(?:\\.|[^"\\])*")\)/.exec(html)
  assert.ok(match)
  assert.deepEqual(JSON.parse(JSON.parse(match[1])), pageToHashMap)
})

test('rejects an invalid cache fingerprint before creating its directory', () => {
  const { root, config } = fixture()
  const cacheDir = path.join(root, 'cache')
  assert.throws(() => makeHtmlCache(config, cacheDir, ''), /invalid HTML cache fingerprint/)
  assert.throws(() => makeHtmlCache(config, cacheDir, '../escape'), /invalid HTML cache fingerprint/)
  assert.equal(fs.existsSync(cacheDir), false)
})

test('normalises an uppercase fingerprint to a lowercase generation', () => {
  const { root, config } = fixture()
  const cacheDir = path.join(root, 'cache')
  makeHtmlCache(config, cacheDir, 'A'.repeat(64))
  assert.equal(fs.existsSync(path.join(cacheDir, 'a'.repeat(16))), true)
  assert.deepEqual(fs.readdirSync(cacheDir), ['a'.repeat(16)])
})

test('refuses a symlinked HTML cache generation', (t) => {
  const { root, config } = fixture()
  const cacheDir = path.join(root, 'cache')
  const external = path.join(root, 'external-cache')
  fs.mkdirSync(external, { recursive: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const fp = 'a'.repeat(64)
  try {
    fs.symlinkSync(
      external,
      path.join(cacheDir, fp.slice(0, 16)),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
  } catch {
    t.skip('symlinks are unavailable')
    return
  }
  assert.throws(() => makeHtmlCache(config, cacheDir, fp), /symlinked HTML cache generation/)
})

test('refuses a symlinked HTML cache root', (t) => {
  const { root, config } = fixture()
  const cacheDir = path.join(root, 'cache')
  const external = path.join(root, 'external-cache')
  fs.mkdirSync(external, { recursive: true })
  try {
    fs.symlinkSync(external, cacheDir, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    t.skip('symlinks are unavailable')
    return
  }
  assert.throws(() => makeHtmlCache(config, cacheDir, 'b'.repeat(64)), /symlinked HTML cache root/)
  assert.deepEqual(fs.readdirSync(external), [])
})
