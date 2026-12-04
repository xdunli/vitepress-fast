// Render a subset of pages from a bundle that was built once by
// `shared-build.mjs`. No bundling happens here: the SSR app and the client
// assets already exist, so this process only runs Vue SSR and writes HTML.
//
// Invoked by shared-build.mjs; not intended to be called directly.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { loadInternalFns } from './lib/internals.mjs'
import { makeHtmlCache } from './lib/html-cache.mjs'
import { writeHtmlStats } from './lib/html-stats.mjs'
import { usesRolldown } from './lib/vp-compat.mjs'

const cwd = process.cwd()
process.env.NODE_ENV = 'production'
const require = createRequire(path.join(cwd, 'package.json'))
const { resolveConfig } = await import(pathToFileURL(require.resolve('vitepress')).href)

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}

const root = path.resolve(arg('root', path.join(cwd, 'docs')))
const shard = Number(arg('shard', '0'))
const total = Number(arg('total', '1'))
const limit = Number(arg('limit', '0')) || 0
const outDir = path.resolve(arg('out', ''))
const tempDir = path.resolve(arg('temp', ''))
const cacheDir = path.resolve(arg('cache', ''))
const stateFile = path.resolve(arg('state', ''))
const iconsFile = arg('icons', '')
const htmlCacheDir = arg('html-cache-dir', '')
const htmlFp = arg('html-fp', '')
const buildTime = arg('build-time', '')
const htmlStatsFile = arg('html-stats', '')
const concurrency = Number(arg('concurrency', '0')) || 0

const started = Date.now()
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
const { renderPage } = await loadInternalFns(cwd)
if (!renderPage) throw new Error('vitepress-fast: renderPage unavailable')

const cfg = await resolveConfig(root, 'build', 'production')
cfg.outDir = outDir
cfg.tempDir = tempDir
cfg.cacheDir = cacheDir
cfg.ignoreDeadLinks = true
if (concurrency > 0) cfg.buildConcurrency = concurrency
const allPages = cfg.pages.slice()
const selected = limit > 0 ? allPages.slice(0, limit) : allPages
cfg.pages = selected.filter((_, i) => i % total === shard)

let htmlCache = null
if (htmlCacheDir && htmlFp && !usesRolldown()) {
  try {
    htmlCache = makeHtmlCache(cfg, htmlCacheDir, htmlFp, buildTime ? { buildTime } : {})
  } catch {
    htmlCache = null
  }
}

const { render } = await import(pathToFileURL(path.join(tempDir, 'app.js')).href)
const usedIcons = new Set()
const result = { output: state.clientOutput }
const pages = [...(shard === 0 ? ['404.md'] : []), ...cfg.pages]
let cacheHits = 0
let cacheMisses = 0
for (const page of pages) {
  const pageId = cfg.rewrites.map[page] || page
  const hit =
    htmlCache &&
    htmlCache.apply(pageId, cfg, {
      result,
      appChunk: state.appChunk,
      cssChunk: state.cssChunk,
      pageToHashMap: state.pageToHashMap,
      metadataScript: state.metadataScript,
      additionalHeadTags: state.additionalHeadTags,
      usedIcons
    })
  if (hit) {
    cacheHits++
    continue
  }
  cacheMisses++
  await renderPage(
    render,
    cfg,
    pageId,
    result,
    state.appChunk,
    state.cssChunk,
    state.assets,
    state.pageToHashMap,
    state.metadataScript,
    state.additionalHeadTags,
    usedIcons
  )
  htmlCache?.save(pageId, cfg)
}

if (iconsFile) {
  fs.writeFileSync(iconsFile, JSON.stringify([...usedIcons]))
}
if (htmlStatsFile && htmlCache) {
  try {
    writeHtmlStats(htmlStatsFile, htmlCache.stats)
  } catch {}
}
console.log(
  `[vp-fast render ${shard + 1}/${total}] ${pages.length} pages in ${(
    (Date.now() - started) / 1000
  ).toFixed(2)}s` +
    (htmlCache ? ` (html cache: ${cacheHits} hit, ${cacheMisses} miss)` : '')
)
