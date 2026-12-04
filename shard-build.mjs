// Parallel, sharded VitePress build.
//
// Each worker renders a subset of pages in its own process, then the shard
// outputs are merged into a single `dist`. Syntax highlighting stays on by
// default; `--no-highlight` is an explicit opt-in speed mode.
//
// The local-search index is generated once for the whole site (a shard only
// sees its own pages, so per-shard indexes would be incomplete). A prebuilt
// index shipped in `cache/` is reused while the Markdown sources are
// unchanged; otherwise it is regenerated before the workers start.

import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import zlib from 'node:zlib'
import { createMergeState, mergeShardPartial, finalizeMerge } from './shard-merge.mjs'
import { linkPublicDir } from './index.mjs'
import { resolveWorkers } from './lib/workers.mjs'
import { vitepressInfo } from './lib/vp-compat.mjs'
import { CACHE_VERSION } from './lib/transform-cache.mjs'
import { cacheReadPath } from './lib/cache-dir.mjs'
import { createSearchContext, docsFromHtml, buildSearchIndex } from './lib/search-docs.mjs'
import { searchSourceFingerprint } from './lib/search-fingerprint.mjs'
import { computeHtmlFingerprint } from './lib/html-fingerprint.mjs'
import { collectHtmlStats, writeHtmlStats } from './lib/html-stats.mjs'
import { pruneHtmlGenerations } from './lib/cache-info.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cwd = process.cwd()
const require = createRequire(path.join(cwd, 'package.json'))
const { resolveConfig } = await import(pathToFileURL(require.resolve('vitepress')).href)

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const workerPlan = resolveWorkers(arg('workers', ''))
const workers = workerPlan.workers
const limit = Number(arg('limit', '0')) || 0
const searchIndex = arg('search-index', '')
const noHighlight = argv.includes('--no-highlight')
const hljs = argv.includes('--hljs')
const saveShikiCache = argv.includes('--save-shiki-cache')
const cacheTransforms = argv.includes('--cache-transforms')
  ? true
  : argv.includes('--no-cache-transforms')
    ? false
    : undefined
const keep = argv.includes('--keep')
const noFast = argv.includes('--no-fast')
const htmlCache = argv.includes('--html-cache') && !noFast
const htmlStatsFile = arg('html-stats', '')
const buildTime = arg('build-time', '')
const cacheMaxHtmlGenerations = Math.max(
  0,
  Math.floor(Number(arg('cache-max-html-generations', '0')) || 0)
)
const noMerge = argv.includes('--no-merge')
const siteRoot = path.resolve(arg('root', path.join(cwd, 'docs')))
const cacheDir = path.resolve(
  arg('cache-dir', process.env.VITEPRESS_FAST_CACHE_DIR || path.join(cwd, 'node_modules', '.cache', 'vitepress-fast'))
)

const t0 = Date.now()
const log = (...p) => console.log(`[shard +${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...p)

const cfg = await resolveConfig(siteRoot, 'build', 'production')
const outDir = arg('out-dir', '') ? path.resolve(arg('out-dir', '')) : cfg.outDir
const pagesAll = limit > 0 ? cfg.pages.slice(0, limit) : cfg.pages
const totalPages = pagesAll.length

// Balance shards (LPT by measured page cost, falling back to page size).
// Round-robin leaves a few seconds on the table when a shard gets all the
// heavy pages; VITEPRESS_FAST_ROUND_ROBIN=1 restores the old behaviour.
let pageAssignment = null
const roundRobin = process.env.VITEPRESS_FAST_ROUND_ROBIN === '1'
// Measured per-page build costs from the previous build (the workers write
// them after rendering). Balancing by measured time beats both round-robin
// (heavy pages can cluster in one shard) and file size (render cost is not
// proportional to it: mermaid/component pages dominate).
let measuredCosts = null
if (limit === 0 && workers > 1) {
  try {
    const file = path.join(cacheDir, 'page-costs.json')
    if (fs.existsSync(file)) measuredCosts = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {}
}
if (!roundRobin && workers > 1) {
  const costOf = measuredCosts
    ? (page) => (measuredCosts[page] || 1)
    : process.env.VITEPRESS_FAST_BALANCE === '1'
      ? (page) => {
          let cost = 1
          try {
            cost = Math.max(1, fs.statSync(path.join(cfg.srcDir, page)).size)
          } catch {}
          return cost
        }
      : null
  if (costOf) {
    const items = pagesAll.map((page, index) => ({ page, index, cost: costOf(page) }))
    items.sort((a, b) => b.cost - a.cost || a.index - b.index)
    const bins = Array.from({ length: workers }, () => ({ pages: [], load: 0 }))
    let tieBreak = 0
    for (const item of items) {
      let bin = bins[0]
      for (const b of bins) {
        if (b.load < bin.load || (b.load === bin.load && b.pages.length < bin.pages.length)) bin = b
      }
      // Same load and page count on several bins: rotate instead of piling
      // every tied page into bins[0].
      const tied = bins.filter((b) => b.load === bin.load && b.pages.length === bin.pages.length)
      if (tied.length > 1) bin = tied[tieBreak++ % tied.length]
      bin.pages.push(item)
      bin.load += item.cost
    }
    pageAssignment = bins.map((b) =>
      b.pages.sort((x, y) => x.index - y.index).map((x) => x.page)
    )
    log(
      `shards balanced by ${measuredCosts ? 'measured page cost' : 'page size'}: ${pageAssignment.map((p) => p.length).join('/')} pages`
    )
  } else if (limit === 0) {
    log('shards: round-robin (no measured cost data yet)')
  }
}
const workRoot = path.join(
  process.env.VITEPRESS_FAST_TMP || path.join(cwd, '.build-tmp'),
  `vp-shard-${process.pid}-${Date.now()}`
)
const shardDirs = Array.from({ length: workers }, (_, i) => path.join(workRoot, `s${i}`))
fs.mkdirSync(workRoot, { recursive: true })
if (pageAssignment) {
  pageAssignment.forEach((pages, i) =>
    fs.writeFileSync(path.join(workRoot, `pages-${i}.json`), JSON.stringify(pages))
  )
  log(`shard assignment written: ${pageAssignment.map((p) => p.length).join('/')} pages per shard`)
}
// When the temp tree lives on another drive, the SSR app cannot resolve the
// site's packages by walking up. Link node_modules next to the work root.
if (process.env.VITEPRESS_FAST_TMP) {
  try {
    fs.symlinkSync(
      path.join(cwd, 'node_modules'),
      path.join(workRoot, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
  } catch {}
}

// Safety net: a build killed mid-flight (Ctrl+C, OOM, CI cancellation) can
// leave a shard tree behind. Those are hundreds of MB each, so sweep old ones.
try {
  const tmpRoot = path.join(cwd, '.build-tmp')
  for (const e of fs.readdirSync(tmpRoot, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith('vp-shard-')) continue
    const p = path.join(tmpRoot, e.name)
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > 2 * 60 * 60 * 1000) {
        fs.rmSync(p, { recursive: true, force: true })
      }
    } catch {}
  }
} catch {}

const vp = vitepressInfo(cwd)
// Pre-create the parallel-build chunk once; workers then just import it.
if (!vp.isV2 && process.env.VITEPRESS_FAST_PARALLEL_SHARDS === '1') {
  try {
    const { prepareParallelBuild } = await import('./lib/parallel-build.mjs')
    prepareParallelBuild()
  } catch {}
}
let htmlFp = ''
if (htmlCache) {
  if (vp.isV2) {
    log('html cache: disabled on VitePress 2 (Rolldown)')
  } else {
    htmlFp = await computeHtmlFingerprint({
      cwd,
      pluginRoot: here,
      cfg,
      vp,
      highlight: noHighlight ? 'none' : hljs ? 'hljs' : 'shiki',
      treeshake: !argv.includes('--no-treeshake')
    })
    log(`html cache: on (fp=${htmlFp.slice(0, 12)})`)
  }
}

const packagedIndex = path.join(
  cacheDir,
  vp.isV2 ? 'search-index.v2.json' : 'search-index.json'
)
const packagedMeta = path.join(
  cacheDir,
  vp.isV2 ? 'search-index.v2.meta.json' : 'search-index.meta.json'
)
const packagedIndexRead = fs.existsSync(packagedIndex)
  ? packagedIndex
  : path.join(here, 'cache', path.basename(packagedIndex))
const packagedMetaRead = fs.existsSync(packagedMeta)
  ? packagedMeta
  : path.join(here, 'cache', path.basename(packagedMeta))

// Hashing every Markdown source is not cheap on a large site. The packaged
// index check, saveIndexCache and applyIndex all need the same value: compute
// it once per build and reuse. This also makes the index metadata describe
// the sources the index was actually built from.
let srcFingerprint = null
async function getSrcFingerprint() {
  if (srcFingerprint === null) srcFingerprint = await searchSourceFingerprint(cfg)
  return srcFingerprint
}

function runSearchPrecompute(outFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(here, 'search-precompute.mjs'), '--root', siteRoot, '--out', outFile, ...(limit > 0 ? ['--limit', String(limit)] : [])],
      { cwd, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' }, stdio: 'inherit' }
    )
    child.on('error', reject)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`search precompute exited ${code}`))
    )
  })
}

let indexFile = searchIndex ? path.resolve(searchIndex) : ''
if (!indexFile && limit === 0 && fs.existsSync(packagedIndexRead) && fs.existsSync(packagedMetaRead)) {
  try {
    const meta = JSON.parse(fs.readFileSync(packagedMetaRead, 'utf8'))
    if (
      meta.fingerprint &&
      meta.vitepress === vp.version &&
      meta.fingerprint === await getSrcFingerprint()
    ) {
      indexFile = packagedIndexRead
      log(`search index: packaged index is up to date (vitepress ${vp.version})`)
    }
  } catch {}
}
// Search-index cache files are read at the start of every build. Write
// them atomically so an interrupted run can never leave a truncated index
// or meta that a later build mistakes for a valid cache.
function atomicWriteSync(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, data)
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true, recursive: true })
    } catch {}
    throw err
  }
}

async function saveIndexMeta() {
  return JSON.stringify({
    fingerprint: await getSrcFingerprint(),
    vitepress: vp.version,
    generatedAt: new Date().toISOString()
  })
}

async function saveIndexCache() {
  if (limit > 0) return
  const tmp = `${packagedIndex}.${process.pid}.tmp`
  try {
    fs.copyFileSync(indexFile, tmp)
    fs.renameSync(tmp, packagedIndex)
    atomicWriteSync(packagedMeta, await saveIndexMeta())
  } catch {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
  }
}

const serialIndex = process.env.VITEPRESS_FAST_SERIAL_INDEX === '1'
const precomputeIndex = process.env.VITEPRESS_FAST_PRECOMPUTE_INDEX === '1'
let mergeState = null
let indexPending = false
let indexPromise = null
let captureSearch = false
if (!indexFile) {
  if (precomputeIndex) {
    indexFile = path.join(workRoot, 'search-index.json')
    if (serialIndex) {
      log('search index: generating for the whole site (serial)...')
      await runSearchPrecompute(indexFile)
      await saveIndexCache()
    } else {
      log('search index: generating for the whole site (in parallel with the bundles)...')
      indexPending = true
      indexPromise = runSearchPrecompute(indexFile).then(saveIndexCache)
      // The Promise is awaited only after all workers finish; attach a handler
      // now so a failure during rendering is not an unhandled rejection.
      indexPromise.catch(() => {})
    }
  } else {
    // Build the index from the HTML the shards already render. The client
    // bundle only needs a placeholder with the right locale keys; the real
    // index replaces those chunks after the merge.
    const locales = Object.keys(cfg.site.locales || {})
    if (!locales.includes('root')) locales.unshift('root')
    indexFile = path.join(workRoot, 'search-placeholder.json')
    fs.writeFileSync(
      indexFile,
      JSON.stringify(Object.fromEntries(locales.map((k) => [k, '{}'])))
    )
    captureSearch = true
    log(`search index: building from rendered HTML (${locales.join(',')}) after the shards`)
  }
}

log(
  `pages=${totalPages} workers=${workers} (${workerPlan.source}) vitepress=${vp.version}${vp.isV2 ? ' rolldown' : ''} highlight=${noHighlight ? 'off' : hljs ? 'hljs' : 'shiki'} out=${outDir}`
)

// Track live worker processes so one failure can stop the rest instead of
// waiting for every sibling to finish rendering.
const workerChildren = new Set()
function stopWorkers() {
  for (const child of workerChildren) {
    try { child.kill() } catch {}
  }
}

function runWorker(i) {
  return new Promise((resolve, reject) => {
    const args = [
      path.join(here, 'worker.mjs'),
      '--root', cfg.srcDir,
      '--shard', String(i),
      '--total', String(workers),
      '--out', shardDirs[i],
      '--search-index', indexFile
    ]
    if (indexPending) args.push('--wait-search-index')
    if (captureSearch) args.push('--capture-search', path.join(shardDirs[i], 'search-capture.json'))
    if (pageAssignment) args.push('--pages-file', path.join(workRoot, `pages-${i}.json`))
    if (htmlCache && htmlFp) {
      args.push('--html-cache-dir', path.join(cacheDir, 'html'), '--html-fp', htmlFp)
      if (buildTime) args.push('--build-time', buildTime)
      if (htmlStatsFile) args.push('--html-stats', path.join(workRoot, `html-stats-${i}.json`))
    }

    if (limit > 0) args.push('--limit', String(limit))
    if (noHighlight) args.push('--no-highlight')
    if (hljs) args.push('--hljs')
    if (cacheTransforms === true) args.push('--cache-transforms')
    if (cacheTransforms === false) args.push('--no-cache-transforms')
    if (argv.includes('--profile')) args.push('--profile')
    if (argv.includes('--no-treeshake')) args.push('--no-treeshake')
    if (noFast) args.push('--no-fast')
    const concurrency = arg('concurrency', '')
    if (concurrency) args.push('--concurrency', concurrency)
    const env = {
      ...process.env,
      NODE_OPTIONS: '--max-old-space-size=3072',
      VITEPRESS_FAST_CACHE_DIR: cacheDir
    }
    if (process.env.VITEPRESS_FAST_CPU_PROFILE) {
      const dir = path.join(cwd, 'profiles')
      fs.mkdirSync(dir, { recursive: true })
      env.NODE_OPTIONS += ` --cpu-prof --cpu-prof-dir=${dir}`
    }
    if (saveShikiCache) {
      args.push('--save-shiki-cache')
      env.VITEPRESS_FAST_SHIKI_CACHE_SAVE = '1'
      env.VITEPRESS_FAST_SHIKI_CACHE_OUT = path.join(shardDirs[i], 'shiki-cache.json.gz')
    }
    const child = spawn(process.execPath, args, {
      cwd,
      env,
      stdio: 'inherit'
    })
    workerChildren.add(child)
    child.on('error', (err) => {
      stopWorkers()
      reject(err)
    })
    child.on('exit', (code) => {
      workerChildren.delete(child)
      if (code !== 0) {
        stopWorkers()
        return reject(new Error(`worker ${i} exited ${code}`))
      }
      // Merge this shard now, while the remaining workers still render.
      if (mergeState) {
        try {
          mergeShardPartial(shardDirs[i], mergeState, i)
        } catch (err) {
          stopWorkers()
          return reject(err)
        }
      }
      resolve()
    })
  })
}

// Each worker dumped the entries it rendered into its own shard directory.
// Union them into the package cache so later builds can skip Shiki entirely.
async function mergeShikiCacheParts(dirs) {
  const target = path.join(cacheDir, 'shiki-cache.json.gz')
  const merged = Object.create(null)
  let salt = null
  let parts = 0
  // Read + gunzip + parse each worker's cache part in parallel, then merge
  // sequentially so the first part's salt wins deterministically.
  const shards = await Promise.all(
    dirs.map(async (dir) => {
      const file = path.join(dir, 'shiki-cache.json.gz')
      if (!fs.existsSync(file)) return null
      try {
        return JSON.parse(zlib.gunzipSync(await fs.promises.readFile(file)).toString('utf8'))
      } catch {
        return null
      }
    })
  )
  for (const json of shards) {
    if (!json?.entries) continue
    if (salt === null) salt = json.salt
    if (json.salt !== salt) continue
    Object.assign(merged, json.entries)
    parts++
  }
  if (!parts) {
    log('shiki cache: no worker cache parts found')
    return
  }
  const payload = zlib.gzipSync(Buffer.from(JSON.stringify({ salt, entries: merged })), { level: 9 })
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(tmp, payload)
    fs.renameSync(tmp, target)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
    log('shiki cache: write failed (build result is still valid):', err?.message || err)
    return
  }
  log(
    `shiki cache: ${Object.keys(merged).length} blocks from ${parts} parts -> ${(
      payload.length / 1024 / 1024
    ).toFixed(1)} MB`
  )
}

let transformCacheEntries = 0
// Each worker writes its own transform-cache part (flagged with a `.dirty`
// marker). Union them into the package cache once, after all workers have
// exited: merging per worker re-gunzips, re-parses and re-gzips the whole
// target cache once per shard, which dominates the merge phase on a large
// site. The parts stay on disk until this runs (shard dirs are removed only
// after the merge), so a build interrupted before the merge still leaves
// them for the next run to union in.
async function mergeTransformCacheParts(dirs) {
  const target = path.join(cacheDir, 'transform-cache.json.gz')
  const parts = []
  for (const dir of dirs) {
    const file = path.join(dir, 'transform-cache.json.gz')
    if (fs.existsSync(file) && fs.existsSync(`${file}.dirty`)) parts.push(file)
  }
  if (!parts.length) return
  const loaded = await Promise.all(
    parts.map(async (file) => {
      try {
        return JSON.parse(zlib.gunzipSync(await fs.promises.readFile(file)).toString('utf8'))
      } catch {
        return null
      }
    })
  )
  let fingerprint = null
  const entries = Object.create(null)
  for (const data of loaded) {
    if (!data?.entries) continue
    if (fingerprint === null) fingerprint = data.fingerprint
    if (data.fingerprint !== fingerprint) continue
    Object.assign(entries, data.entries)
  }
  if (fingerprint === null) return
  // Workers write only their new entries (cacheDelta). Load the shared base
  // once here, then union each part's delta onto it. Older workers may still
  // write full maps; unioning those is harmless. This keeps the merge cost
  // O(cache + total deltas) instead of O(N * cache).
  try {
    let base = Object.create(null)
    if (fs.existsSync(target)) {
      const data = JSON.parse(zlib.gunzipSync(await fs.promises.readFile(target)))
      if (data?.fingerprint === fingerprint && data?.entries) base = data.entries
    }
    const merged = Object.assign(Object.create(null), base, entries)
    const maxEntriesRaw = Number(process.env.VITEPRESS_FAST_CACHE_MAX_ENTRIES)
    const maxEntries =
      Number.isFinite(maxEntriesRaw) && maxEntriesRaw > 0
        ? Math.floor(maxEntriesRaw)
        : 50000
    let finalEntries = merged
    const keys = Object.keys(merged)
    if (keys.length > maxEntries) {
      // Object insertion order puts the oldest base entries first; keep the
      // newest tail so a large site cannot grow one gzip without bound.
      finalEntries = Object.create(null)
      for (const key of keys.slice(-maxEntries)) finalEntries[key] = merged[key]
    }
    const payload = zlib.gzipSync(
      Buffer.from(JSON.stringify({ version: CACHE_VERSION, fingerprint, entries: finalEntries })),
      { level: 6 }
    )
    fs.mkdirSync(path.dirname(target), { recursive: true })
    // Write-then-rename: a crash mid-write must not truncate a cache that
    // took every worker a full build to produce.
    const tmp = `${target}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, payload)
      fs.renameSync(tmp, target)
    } catch (err) {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {}
      throw err
    }
    transformCacheEntries = Object.keys(finalEntries).length
  } catch {}
}

// Seed each shard's cache from the package cache so a warm run hits in every
// worker. Each worker saves back to its own file; the parts are merged after
// the build (concurrent writes to one gzipped file would clobber each other).
if (limit === 0) {
  const pkgCache = cacheReadPath(cwd, 'transform-cache.json.gz', process.env, path.join(here, 'cache'))
  if (fs.existsSync(pkgCache)) {
    for (const dir of shardDirs) {
      fs.mkdirSync(dir, { recursive: true })
      try {
        fs.copyFileSync(pkgCache, path.join(dir, 'transform-cache.json.gz'))
      } catch {}
    }
  }
}

async function applyIndex(index, source, cacheOk = true) {
  // A partial index must never be persisted as a valid cache: the next build
  // would reuse it and silently omit the uncaptured pages.
  if (limit === 0 && cacheOk) {
    try {
      atomicWriteSync(packagedIndex, JSON.stringify(index))
      atomicWriteSync(packagedMeta, await saveIndexMeta())
    } catch {}
  }
  let written = 0
  const chunksDir = path.join(outDir, 'assets', 'chunks')
  if (fs.existsSync(chunksDir)) {
    for (const file of fs.readdirSync(chunksDir)) {
      const m = /^@localSearchIndex([^.]+)\.[^/]+\.js$/.exec(file)
      if (!m) continue
      const locale = m[1]
      fs.writeFileSync(
        path.join(chunksDir, file),
        `export default ${JSON.stringify(index[locale] ?? '{}')};\n`
      )
      written++
    }
  }
  log(
    `search index: ${Object.keys(index).length} locales, ${written} chunks applied (${source})`
  )
}

async function buildIndexFromCapture() {
  const merged = {}
  const captures = await Promise.all(
    shardDirs.map(async (dir) => {
      const file = path.join(dir, 'search-capture.json')
      if (!fs.existsSync(file)) return {}
      try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8'))
      } catch {
        return {}
      }
    })
  )
  for (const c of captures) Object.assign(merged, c)
  const ctx = createSearchContext(cfg, vp)
  const docs = []
  let missing = 0
  const missingPages = []
  const pages = limit > 0 ? cfg.pages.slice(0, limit) : cfg.pages
  for (const page of pages) {
    const html = merged[page]
    if (html === undefined) {
      missing++
      if (missingPages.length < 8) missingPages.push(page)
      continue
    }
    docs.push(...docsFromHtml(ctx, page, html))
  }
  if (missing === pages.length) {
    throw new Error(
      `search index: no page captures found (${missing}/${pages.length} missing)`
    )
  }
  const index = buildSearchIndex(ctx, docs)
  await applyIndex(
    index,
    `parent, ${docs.length} sections, ${missing} missing`,
    missing === 0
  )
}

function waitForCaptures(files, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs
  const sleep = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    // A pending poll must not keep the process alive after a worker failed.
    if (typeof timer.unref === 'function') timer.unref()
  })
  return (async () => {
    for (;;) {
      if (signal?.aborted) throw new Error('search capture wait aborted')
      if (files.every((f) => fs.existsSync(f))) return
      if (Date.now() > deadline) throw new Error('search capture timeout')
      await sleep(150)
    }
  })()
}

function runIndexBuild() {
  const out = path.join(workRoot, 'search-index.json')
  return new Promise((resolve, reject) => {
    const args = [
      path.join(here, 'search-index-build.mjs'),
      '--root', siteRoot,
      '--work', workRoot,
      '--shards', String(workers),
      '--out', out
    ]
    if (limit > 0) args.push('--limit', String(limit))
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' },
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('exit', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`search index build exited ${code}`))
    )
  })
}

// Start the index builder before the workers finish: it waits for the client
// build's captures, then runs alongside SSR bundling and page rendering.
let indexBuild = null
const captureAbort = new AbortController()
if (captureSearch) {
  indexBuild = (async () => {
    await waitForCaptures(
      shardDirs.map((d) => path.join(d, 'search-capture.json')),
      20 * 60 * 1000,
      captureAbort.signal
    )
    return runIndexBuild()
  })()
  indexBuild.catch(() => {})
}

try {
  // Spawn the workers first: clearing the previous dist is a synchronous
  // recursive delete of thousands of files (a few seconds on Windows).
  // Starting it after spawn overlaps that cost with the workers' fixed
  // startup/bundle phase instead of blocking every worker from starting.
  const workerPromises = shardDirs.map((_, i) => runWorker(i))
  if (!noMerge) mergeState = createMergeState(outDir)
  // Public files are identical in every shard: link them once in the parent
  // while the workers render, instead of four times inside the shards.
  let publicPromise = null
  if (!noMerge) {
    publicPromise = (async () => {
      const t = Date.now()
      const r = await linkPublicDir(path.join(cfg.srcDir, 'public'), outDir)
      log(
        `public: ${r.linked} linked, ${r.copied} copied (${((Date.now() - t) / 1000).toFixed(2)}s)`
      )
    })()
    publicPromise.catch(() => {})
  }
  await Promise.all(workerPromises)
  if (publicPromise) await publicPromise
  if (indexPromise) await indexPromise
  if (htmlStatsFile && htmlFp) {
    try {
      const stats = collectHtmlStats(workRoot)
      if (stats.workers > 0) writeHtmlStats(htmlStatsFile, stats)
    } catch {}
  }
  log('all shards done')
  if (limit === 0) await mergeTransformCacheParts(shardDirs)
  if (limit === 0) {
    // Union the workers' per-page timings into the package cache so the next
    // build can balance shards by measured cost. Prune to the current page
    // set so the file stays small as pages come and go.
    const costs = {}
    const shardCosts = await Promise.all(
      shardDirs.map(async (dir) => {
        try {
          return JSON.parse(await fs.promises.readFile(path.join(dir, 'page-costs.json'), 'utf8'))
        } catch {
          return {}
        }
      })
    )
    for (const c of shardCosts) Object.assign(costs, c)
    if (Object.keys(costs).length) {
      try {
        const prune = {}
        for (const page of pagesAll) if (costs[page]) prune[page] = costs[page]
        atomicWriteSync(path.join(cacheDir, 'page-costs.json'), JSON.stringify(prune))
      } catch {}
    }
  }
  if (!noMerge) {
    await finalizeMerge(shardDirs, mergeState, log)
  }
  if (limit === 0 && transformCacheEntries) {
    log(`transform cache: ${transformCacheEntries} entries`)
  }
  if (captureSearch) {
    let built = null
    if (indexBuild) {
      try {
        built = await indexBuild
      } catch (err) {
        log('search index child failed:', err?.message || err)
      }
    }
    if (built) await applyIndex(JSON.parse(fs.readFileSync(built, 'utf8')), 'child process')
    else await buildIndexFromCapture()
  }
  if (cacheMaxHtmlGenerations > 0 && htmlFp && (!htmlStatsFile || fs.existsSync(htmlStatsFile))) {
    try {
      const pruned = pruneHtmlGenerations(cacheDir, {
        keep: cacheMaxHtmlGenerations,
        currentFp: htmlFp
      })
      if (pruned.removed > 0) {
        log(
          `html cache: pruned ${pruned.removed} old generation${
            pruned.removed === 1 ? '' : 's'
          } (${(pruned.bytes / 1024).toFixed(1)} KB)`
        )
      }
    } catch (err) {
      log('html cache: prune failed (build result is still valid):', err?.message || err)
    }
  }
  log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
  // Authoring step, deliberately after the timing line: it only needs to run
  // when the Markdown sources changed and the cache should be refreshed.
  if (saveShikiCache) await mergeShikiCacheParts(shardDirs)
  if (!keep) {
    // Delete in the background: ~1.6 GB of shard temp trees would otherwise
    // add ~10 s to the user-visible build time. The startup sweeper removes
    // leftovers if the detached process loses the race with process exit.
    try {
      const child = spawn(
        process.execPath,
        ['-e', `require('fs').rmSync(${JSON.stringify(workRoot)},{recursive:true,force:true})`],
        { detached: true, stdio: 'ignore', windowsHide: true }
      )
      child.unref()
    } catch {
      try {
        fs.rmSync(workRoot, { recursive: true, force: true })
      } catch {}
    }
  }
} catch (err) {
  // Stop the capture poll immediately: a failed worker never writes its
  // capture, and leaving the 150ms timer running can hang the process.
  captureAbort.abort()
  log('FAILED:', err?.stack || err)
  log('shards kept at', workRoot)
  process.exitCode = 1
}


