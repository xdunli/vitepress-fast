// Build the local-search index from the Markdown HTML captured by the shard
// workers. Runs as a separate process while the workers are still bundling
// the SSR app and rendering pages, so the index build is off the critical
// path on machines with spare cores.
//
// Usage: node search-index-build.mjs --root <site> --work <shard work dir> \
//          --shards N --out <index.json> [--limit N]

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { vitepressInfo } from './lib/vp-compat.mjs'
import { createSearchContext, docsFromHtml, buildSearchIndex } from './lib/search-docs.mjs'

const cwd = process.cwd()
const require = createRequire(path.join(cwd, 'package.json'))
const { resolveConfig } = await import(pathToFileURL(require.resolve('vitepress')).href)
const vp = vitepressInfo(cwd)

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const root = path.resolve(arg('root', path.join(cwd, 'docs')))
const workRoot = path.resolve(arg('work', path.join(cwd, '.build-tmp')))
const shards = Math.max(1, Number(arg('shards', '1')) || 1)
const outFile = path.resolve(arg('out', path.join(workRoot, 'search-index.json')))
const limit = Number(arg('limit', '0')) || 0

const cfg = await resolveConfig(root, 'build', 'production')
if (limit > 0) cfg.pages = cfg.pages.slice(0, limit)

const merged = Object.create(null)
let parts = 0
const captures = await Promise.all(
  Array.from({ length: shards }, async (_, i) => {
    const file = path.join(workRoot, `s${i}`, 'search-capture.json')
    if (!fs.existsSync(file)) return { data: {}, count: 0 }
    try {
      const data = JSON.parse(await fs.promises.readFile(file, 'utf8'))
      return { data, count: 1 }
    } catch {
      return { data: {}, count: 0 }
    }
  })
)
for (const { data, count } of captures) {
  Object.assign(merged, data)
  parts += count
}

// VitePress excludes pages whose frontmatter sets `search: false`; the
// precompute path honours it via env.frontmatter, but the capture path only
// has rendered HTML. Read the source frontmatter directly so the default
// capture build indexes exactly the same set of pages.
function searchDisabled(page) {
  const file = path.join(cfg.srcDir, page)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return false
  }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)
  if (!fm) return false
  // Only match a top-level `search: false` key (no indentation).
  return /(?:^|\r?\n)search\s*:\s*false\s*(?:#.*)?(?=\r?\n|$)/m.test(fm[1])
}

const ctx = createSearchContext(cfg, vp)
const docs = []
let missing = 0
let skipped = 0
for (const page of cfg.pages) {
  if (searchDisabled(page)) {
    skipped++
    continue
  }
  const html = merged[page]
  if (html === undefined) {
    missing++
    continue
  }
  docs.push(...docsFromHtml(ctx, page, html))
}
const index = buildSearchIndex(ctx, docs)
fs.mkdirSync(path.dirname(outFile), { recursive: true })
const tmp = `${outFile}.${process.pid}.tmp`
try {
  fs.writeFileSync(tmp, JSON.stringify(index))
  fs.renameSync(tmp, outFile)
} catch (err) {
  try {
    fs.rmSync(tmp, { force: true })
  } catch {}
  throw err
}
const line =
  `[search-index] pages=${cfg.pages.length} sections=${docs.length} skipped=${skipped} missing=${missing} parts=${parts} bytes=${fs.statSync(outFile).size}`
console.log(line)
if (missing > 0) {
  // A partial miss can be legitimate (e.g. pages restored from the HTML
  // cache never run the markdown transform), but it must never be silent:
  // those pages simply will not appear in local search.
  console.warn(`[search-index] WARNING: ${missing} page(s) have no capture and are not indexed`)
}
if (parts === 0 && cfg.pages.length > 0) {
  // No worker produced a capture at all. Fail so the parent falls back to
  // its in-process index build instead of shipping an empty index.
  console.error('[search-index] no search captures were produced')
  process.exitCode = 1
}
