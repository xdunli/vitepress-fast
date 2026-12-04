#!/usr/bin/env node
// vitepress-fast CLI
//
// Default: bundle once with VitePress' own Shiki highlighting, then render
// pages in parallel from that single build (one shared client runtime).
//   - `--hljs`          swap Shiki for highlight.js (faster, different theme)
//   - `--no-highlight`  opt-in speed mode: fenced code is escaped, not coloured
//   - `--workers N`     number of render workers (default: auto, see lib/workers.mjs)
//   - `--no-shard`      use the single-process parallel client/server path
//   - `--shard`         legacy per-shard bundling (faster, but cross-shard SPA is unsafe)
//   - `--externalize`   experimental: client shell once + per-shard page chunks + SSR (slower)
//   - `--snapshot`      opt-in local snapshot restore/save (not used by CI)
//
// Cloud CI does a clean checkout every time, so snapshots are off by default.

import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { applyToSiteConfig } from './index.mjs'
import { resolveWorkers, describeWorkers } from './lib/workers.mjs'
import { vitepressInfo, usesRolldown } from './lib/vp-compat.mjs'
import { pluginTag as makePluginTag } from './lib/version.mjs'
import {
  computeSnapshotFingerprint,
  isSnapshotValid,
  readSnapshotMeta,
  restoreSnapshot,
  saveSnapshot
} from './lib/snapshot.mjs'
import { makeHtmlCache } from './lib/html-cache.mjs'
import { computeHtmlFingerprint } from './lib/html-fingerprint.mjs'
import { readHtmlStats } from './lib/html-stats.mjs'
import { pruneHtmlGenerations } from './lib/cache-info.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cwd = process.cwd()
const require = createRequire(path.join(cwd, 'package.json'))
// Accept both `--root docs` and `--root=docs`. The rest of the CLI only has
// to deal with the two-token form, including its missing-value validation.
function normalizeEquals(input) {
  const out = []
  for (const token of input) {
    if (token.startsWith('--') && token.includes('=')) {
      const eq = token.indexOf('=')
      out.push(token.slice(0, eq), token.slice(eq + 1))
    } else {
      out.push(token)
    }
  }
  return out
}
const argv = normalizeEquals(process.argv.slice(2))

function packageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function printHelp() {
  console.log(`vitepress-fast ${packageVersion()} — faster VitePress builds, pages generated in parallel.

Usage
  vitepress-fast [options]
  vitepress-fast serve [--dir <dist>] [--port 4173] [--host 127.0.0.1] [--base /]

Build
  --root <dir>              VitePress site root (default ./docs)
  --out-dir <dir>           write the result somewhere else
  --workers <n>             number of render processes (default: auto)
  --limit <n>               build only the first n pages (smoke tests)
  --concurrency <n>         SSR render concurrency (VitePress default)
  --hljs                    highlight code with highlight.js
  --no-highlight            render fenced code as plain text
  --save-shiki-cache        persist rendered Shiki blocks for later builds
  --cache-transforms        cache Markdown->Vue transforms (default)
  --no-cache-transforms     disable the transform cache
  --html-cache              reuse rendered HTML for unchanged pages
  --cache-dir <dir>         cache location (default node_modules/.cache/vitepress-fast)
  --cache-max-entries <n>   transform-cache entry cap (default 50000)
  --cache-max-html-generations <n> keep N HTML cache generations (0 disables pruning)
  --shard                   legacy per-shard bundling
  --no-shared               same as --shard
  --shared                  force the shared-bundle path
  --no-shard                single-process build with parallel client/server
  --externalize             experimental: client shell once + page chunks
  --no-parallel             disable the parallel client/server patch
  --no-fast                 disable plugin build-time optimizations
  --no-treeshake            skip Rollup tree-shaking
  --search-index <file>     reuse a specific search index file
  --profile                 print per-hook timings
  --report <file>           write a JSON build report
  --check-links             fail when a page links to a missing page
  --check-anchors           also validate #fragment targets (implies links)
  --check-assets            also validate local img/script/link asset targets
  --keep                    keep the temporary shard directories
  --no-merge                stop after the shards finish
  --snapshot                restore/save a local build snapshot
  --no-snapshot             ignore an existing snapshot
  --save-snapshot           save the current dist as a snapshot
  --force                   rebuild even if the snapshot is valid
  --snapshot-dir <dir>      snapshot location
  --repo <dir>              repository root (default: current directory)
  -h, --help                show this help
  -v, --version             print the version

Serve
  --dir <dist>              directory to serve (default docs/.vitepress/dist)
  --port <n>                port (default 4173)
  --host <host>             bind address (default 127.0.0.1)
  --base <path>             URL prefix the site was built with

Cache
  vitepress-fast cache info [--json] [--cache-dir <dir>]
  vitepress-fast cache clean [--html-only] [--force] [--cache-dir <dir>]
  vitepress-fast cache prune [--html-keep <n>] [--current-fp <hash>] [--dry-run] [--force] [--cache-dir <dir>]

Environment
  VITEPRESS_FAST_WORKERS        worker count when --workers is absent
  VITEPRESS_FAST_CACHE_DIR      cache location
  VITEPRESS_FAST_DEBUG          print cache hit/miss counters
  VITEPRESS_FAST_TMP            shard temp directory
  VITEPRESS_FAST_EXTERNALIZED=1 same as --externalize
`)
}

function printServeHelp() {
  console.log(`vitepress-fast ${packageVersion()} — static preview server.

Usage
  vitepress-fast serve [options]

Options
  --dir <dist>              directory to serve (default docs/.vitepress/dist)
  --port <n>                port (default 4173)
  --host <host>             bind address (default 127.0.0.1)
  --base <path>             URL prefix the site was built with
  -h, --help                show this help
  -v, --version             print the version

The server supports HEAD, single-range requests and directory redirects.
`)
}

function printCacheHelp() {
  console.log(`vitepress-fast ${packageVersion()} — inspect or reset the build cache.

Usage
  vitepress-fast cache info  [--cache-dir <dir>] [--json]
  vitepress-fast cache clean [--cache-dir <dir>] [--html-only] [--force]
  vitepress-fast cache prune [--cache-dir <dir>] [--html-keep 3] [--current-fp <hash>] [--dry-run] [--force]

The default cache directory is node_modules/.cache/vitepress-fast.
cache prune keeps the newest HTML generations and leaves other cache files
alone; --html-keep 0 removes every HTML generation, and --dry-run only reports
what would be removed. --current-fp protects the generation for one HTML cache
fingerprint (or its 16-character directory prefix) from removal. A directory
with non-cache entries is refused unless --force is passed.
`)
}

const serveCommand = argv[0] === 'serve'
const cacheCommand = argv[0] === 'cache'
if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
  if (serveCommand) printServeHelp()
  else if (cacheCommand) printCacheHelp()
  else printHelp()
  process.exit(0)
}
if (argv.includes('--version') || argv.includes('-v')) {
  console.log(`vitepress-fast ${packageVersion()}`)
  process.exit(0)
}

function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  const next = argv[i + 1]
  // A following flag is not a value: `--workers --limit 2` must not turn
  // `--limit` into the workers value.
  return i >= 0 && next !== undefined && !next.startsWith('--') ? next : fallback
}

// Fail loudly on invalid numeric options instead of silently falling back or
// forwarding an absurd worker count to the build children.
function requireInt(name, raw, min, max) {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    console.error(
      `[vitepress-fast] invalid --${name}: ${JSON.stringify(raw)} (expected integer ${min}-${max})`
    )
    process.exit(1)
  }
  return value
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}

function formatAge(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

// `cache` is a maintenance command: no VitePress import, no build.
if (cacheCommand) {
  const { inspectCache, cleanCache, isKnownCacheEntry, pruneHtmlGenerations, unknownHtmlEntries } =
    await import('./lib/cache-info.mjs')
  let action = 'info'
  let first = 1
  if (argv[1] && !argv[1].startsWith('-')) {
    action = argv[1]
    first = 2
  }
  if (action !== 'info' && action !== 'clean' && action !== 'prune') {
    console.error(`[vitepress-fast] unknown cache command: ${action} (expected info, clean or prune)`)
    process.exit(1)
  }
  const CACHE_BOOLEAN = new Set(['help', 'version', 'json', 'html-only', 'force', 'dry-run'])
  const CACHE_VALUE = new Set(['cache-dir', 'html-keep', 'current-fp'])
  for (let i = first; i < argv.length; i++) {
    const token = argv[i]
    if (token === '-h' || token === '-v') continue
    if (!token.startsWith('--')) {
      console.error(`[vitepress-fast] unexpected argument: ${token}`)
      process.exit(1)
    }
    const name = token.slice(2)
    if (!CACHE_BOOLEAN.has(name) && !CACHE_VALUE.has(name)) {
      console.error(`[vitepress-fast] unknown cache option: --${name}`)
      process.exit(1)
    }
    if (CACHE_VALUE.has(name)) {
      const next = argv[i + 1]
      if (next === undefined || next === '' || next.startsWith('--')) {
        console.error(`[vitepress-fast] missing value for: --${name}`)
        process.exit(1)
      }
      i++
    }
  }
  const dir = path.resolve(
    cwd,
    arg('cache-dir', process.env.VITEPRESS_FAST_CACHE_DIR || path.join('node_modules', '.cache', 'vitepress-fast'))
  )
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) {
    console.error(`[vitepress-fast] not a cache directory: ${dir}`)
    process.exit(1)
  }
  if (action === 'prune') {
    const keep = requireInt('html-keep', arg('html-keep', '3'), 0, 1000)
    const dryRun = argv.includes('--dry-run')
    const stats = inspectCache(dir)
    const unknown = Object.keys(stats.groups).filter((name) => !isKnownCacheEntry(name))
    if (stats.files > 0 && unknown.length > 0 && !argv.includes('--force')) {
      console.error(
        `[vitepress-fast] refusing to prune ${dir}: it contains non-cache entries (${unknown
          .slice(0, 3)
          .join(', ')}); pass --force if this really is a cache directory`
      )
      process.exit(1)
    }
    const unknownHtml = unknownHtmlEntries(dir)
    if (unknownHtml.length > 0 && !argv.includes('--force')) {
      console.error(
        `[vitepress-fast] refusing to prune ${path.join(dir, 'html')}: it contains non-cache entries (${unknownHtml
          .slice(0, 3)
          .join(', ')}); pass --force if this really is an HTML cache directory`
      )
      process.exit(1)
    }
    const result = pruneHtmlGenerations(dir, {
      keep,
      dryRun,
      currentFp: arg('current-fp', '')
    })
    if (result.removed === 0) {
      console.log(`[vitepress-fast] no HTML generations to prune (keeping ${keep})`)
    } else {
      console.log(
        `[vitepress-fast] ${dryRun ? 'would prune' : 'pruned'} ${result.removed} HTML generation${
          result.removed === 1 ? '' : 's'
        } (${result.files} file${result.files === 1 ? '' : 's'}, ${formatBytes(result.bytes)}); kept the newest ${keep}`
      )
    }
    process.exit(0)
  }
  if (action === 'clean') {
    let result
    try {
      result = cleanCache(dir, {
        htmlOnly: argv.includes('--html-only'),
        force: argv.includes('--force')
      })
    } catch (error) {
      console.error(`[vitepress-fast] ${error.message}`)
      process.exit(1)
    }
    if (!result.removed) {
      console.log(`[vitepress-fast] cache is already empty: ${dir}`)
    } else {
      console.log(
        `[vitepress-fast] removed ${result.files} files (${formatBytes(result.bytes)}) from ${result.target}`
      )
    }
    process.exit(0)
  }
  const stats = inspectCache(dir)
  if (argv.includes('--json')) {
    console.log(JSON.stringify(stats, null, 2))
    process.exit(0)
  }
  console.log(`cache: ${stats.dir}`)
  console.log(`exists: ${stats.exists ? 'yes' : 'no'}`)
  console.log(`files: ${stats.files} (${formatBytes(stats.bytes)})`)
  console.log(
    `html: ${stats.htmlFiles} file${stats.htmlFiles === 1 ? '' : 's'} (${formatBytes(
      stats.htmlBytes
    )}), ${stats.htmlGenerations} generation${stats.htmlGenerations === 1 ? '' : 's'}`
  )
  const generations = Object.entries(stats.htmlGenerationBytes || {}).sort((a, b) => b[1] - a[1])
  for (const [name, bytes] of generations.slice(0, 6)) {
    const updatedAt = stats.htmlGenerationStats?.[name]?.updatedAt
    const age = updatedAt ? `, ${formatAge(Date.now() - updatedAt)} old` : ''
    console.log(`  html/${name} ${formatBytes(bytes)}${age}`)
  }
  if (generations.length > 6) {
    console.log(`  ... ${generations.length - 6} more HTML generation${generations.length - 6 === 1 ? '' : 's'}`)
  }
  if (stats.unknownHtml?.length) {
    console.log(
      `  unknown html entries: ${stats.unknownHtml.slice(0, 3).join(', ')}${
        stats.unknownHtml.length > 3 ? ` (+${stats.unknownHtml.length - 3})` : ''
      }`
    )
  }
  const groups = Object.entries(stats.groups).sort((a, b) => b[1].bytes - a[1].bytes)
  for (const [name, value] of groups.slice(0, 12)) {
    console.log(
      `  ${name.padEnd(28)} ${String(value.files).padStart(6)} file${
        value.files === 1 ? ' ' : 's'
      } ${formatBytes(value.bytes)}`
    )
  }
  process.exit(0)
}

// `serve` never builds: it only needs a directory, so it runs before VitePress
// is imported (and works even in a checkout without VitePress installed).
if (argv[0] === 'serve') {
  const SERVE_BOOLEAN = new Set(['help', 'version'])
  const SERVE_VALUE = new Set(['dir', 'port', 'host', 'base'])
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]
    if (token === '-h' || token === '-v') continue
    if (!token.startsWith('--')) {
      console.error(`[vitepress-fast] unexpected argument: ${token}`)
      process.exit(1)
    }
    const name = token.slice(2)
    if (!SERVE_BOOLEAN.has(name) && !SERVE_VALUE.has(name)) {
      console.error(`[vitepress-fast] unknown serve option: --${name}`)
      process.exit(1)
    }
    if (SERVE_VALUE.has(name)) {
      const next = argv[i + 1]
      if (next === undefined || next === '' || next.startsWith('--')) {
        console.error(`[vitepress-fast] missing value for: --${name}`)
        process.exit(1)
      }
      i++
    }
  }
  const { startServer } = await import('./serve.mjs')
  const dir = path.resolve(arg('dir', path.join(cwd, 'docs', '.vitepress', 'dist')))
  if (!fs.existsSync(dir)) {
    console.error(`[vitepress-fast] no such directory: ${dir}`)
    process.exit(1)
  }
  const port = requireInt('port', arg('port', '4173'), 1, 65535)
  try {
    await startServer(dir, {
      port,
      host: arg('host', '127.0.0.1'),
      base: arg('base', '/')
    })
  } catch (err) {
    console.error(`[vitepress-fast] cannot start server: ${err?.message || err}`)
    process.exit(1)
  }
  // Keep the module pending; the server's event loop owns the process now.
  await new Promise(() => {})
}

// Reject typos instead of silently building with different options. The build
// CLI only sees user-facing flags: the child builders are separate entrypoints
// with their own internal arguments.
const BUILD_BOOLEAN = new Set([
  'help', 'version', 'hljs', 'no-highlight', 'no-shard', 'shard', 'no-shared',
  'shared', 'externalize', 'no-treeshake', 'no-parallel', 'no-fast', 'fast',
  'save-shiki-cache', 'cache-transforms', 'no-cache-transforms', 'html-cache',
  'keep', 'no-merge', 'profile', 'snapshot', 'no-snapshot', 'save-snapshot',
  'force', 'check-links', 'check-anchors', 'check-assets'
])
const BUILD_VALUE = new Set([
  'root', 'repo', 'workers', 'limit', 'out-dir', 'concurrency', 'search-index',
  'snapshot-dir', 'report', 'cache-dir', 'cache-max-entries',
  'cache-max-html-generations'
])
for (let i = 0; i < argv.length; i++) {
  const token = argv[i]
  if (!token.startsWith('-')) {
    console.error(`[vitepress-fast] unexpected argument: ${token}`)
    process.exit(1)
  }
  if (token.startsWith('--')) {
    const name = token.slice(2)
    if (!BUILD_BOOLEAN.has(name) && !BUILD_VALUE.has(name)) {
      console.error(`[vitepress-fast] unknown option: --${name}`)
      process.exit(1)
    }
    if (BUILD_VALUE.has(name)) {
      const next = argv[i + 1]
      if (next === undefined || next === '' || next.startsWith('--')) {
        console.error(`[vitepress-fast] missing value for: --${name}`)
        process.exit(1)
      }
      i++
    }
  } else if (token !== '-h' && token !== '-v') {
    console.error(`[vitepress-fast] unknown option: ${token}`)
    process.exit(1)
  }
}

const vitepressModule = await import(pathToFileURL(require.resolve('vitepress')).href)
const { resolveConfig } = vitepressModule

const root = path.resolve(arg('root', path.join(cwd, 'docs')))
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`[vitepress-fast] no such site root: ${root}`)
  process.exit(1)
}
const repoRoot = path.resolve(arg('repo', cwd))
const snapshotMode = argv.includes('--snapshot') && !argv.includes('--no-snapshot')
const force = argv.includes('--force')
const limit = requireInt('limit', arg('limit', '0'), 0, 1000000)
const outDirOverride = arg('out-dir', '')
const workersRaw = arg('workers', '')
if (workersRaw !== '') requireInt('workers', workersRaw, 1, 64)
const workerPlan = resolveWorkers(workersRaw)
const workers = workerPlan.workers
const cacheDir = path.resolve(
  cwd,
  arg('cache-dir', process.env.VITEPRESS_FAST_CACHE_DIR || path.join('node_modules', '.cache', 'vitepress-fast'))
)
// Also inherited by the plugin in the single-process path and by every child.
process.env.VITEPRESS_FAST_CACHE_DIR = cacheDir
const cacheMaxEntries = requireInt(
  'cache-max-entries',
  arg('cache-max-entries', '50000'),
  1,
  10000000
)
process.env.VITEPRESS_FAST_CACHE_MAX_ENTRIES = String(cacheMaxEntries)
const cacheMaxHtmlGenerations = requireInt(
  'cache-max-html-generations',
  arg('cache-max-html-generations', '0'),
  0,
  1000
)
const buildConcurrency = requireInt('concurrency', arg('concurrency', '0'), 0, 64)
const noHighlight = argv.includes('--no-highlight')
const snapshotDir = path.resolve(arg('snapshot-dir', path.join(here, 'snapshot')))
const pluginTag = makePluginTag()
const customSearchIndex = arg('search-index', '')
function searchIndexTag() {
  if (!customSearchIndex) return 'searchIndex=auto'
  const absolute = path.resolve(customSearchIndex)
  try {
    const stat = fs.statSync(absolute)
    return `searchIndex=${absolute}:${stat.size}:${Math.floor(stat.mtimeMs)}`
  } catch {
    return `searchIndex=${absolute}:missing`
  }
}
// A snapshot is only valid for the build variant that produced it. Keep the
// CLI-only switches that change output in the fingerprint; otherwise a
// `--hljs` snapshot could be restored for a Shiki build, or a `--limit 2`
// smoke-test snapshot could replace a full site.
const snapshotExtra = [
  pluginTag,
  `limit=${limit}`,
  `highlight=${noHighlight ? 'none' : argv.includes('--hljs') ? 'hljs' : 'shiki'}`,
  `treeshake=${!argv.includes('--no-treeshake')}`,
  `noFast=${argv.includes('--no-fast')}`,
  `noParallel=${argv.includes('--no-parallel')}`,
  `noMerge=${argv.includes('--no-merge')}`,
  searchIndexTag(),
  `mode=${
    argv.includes('--no-shard')
      ? 'single'
      : argv.includes('--externalize')
        ? 'externalize'
        : argv.includes('--shard') && !argv.includes('--shared')
          ? 'shard'
          : 'shared'
  }`
]
const configDirOf = (cfg) => (cfg.configPath ? path.dirname(cfg.configPath) : '')

const t0 = Date.now()
const log = (...p) => console.log(`[vitepress-fast +${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...p)

let lastLinkResult = null
let lastHtmlStats = null
let lastHtmlCacheActive = null
const linkChecksRequested = () =>
  argv.includes('--check-links') ||
  argv.includes('--check-anchors') ||
  argv.includes('--check-assets')
// VitePress disables its dead-link check on the parallel paths, so run it on
// the merged result instead. Only page content is checked; theme links such as
// the language switcher are allowed to point outside the current locale.
async function checkOutputLinks() {
  let cfg
  try {
    cfg = await resolveConfig(root, 'build', 'production')
  } catch {
    return true
  }
  const dist = outDirOverride ? path.resolve(outDirOverride) : cfg.outDir
  const { checkLinks } = await import('./lib/link-check.mjs')
  const result = checkLinks(dist, {
    base: cfg.site?.base || '/',
    cleanUrls: !!cfg.cleanUrls,
    checkAnchors: argv.includes('--check-anchors'),
    checkAssets: argv.includes('--check-assets')
  })
  lastLinkResult = result
  log(
    `links: ${result.checked} checked, ${result.broken.length} broken` +
      (argv.includes('--check-anchors')
        ? `; anchors: ${result.anchorsChecked} checked, ${result.anchorsBroken} broken`
        : '') +
      (argv.includes('--check-assets')
        ? `; assets: ${result.assetsChecked} checked, ${result.assetsBroken} broken`
        : '')
  )
  for (const item of result.broken.slice(0, 8)) {
    const detail = item.fragment ? `#${item.fragment}` : item.href
    const label = item.kind === 'asset' ? 'broken asset' : 'broken link'
    console.error(`[vitepress-fast] ${label}: ${item.page} -> ${detail}`)
  }
  if (result.broken.length > 8) {
    console.error(`[vitepress-fast] ... and ${result.broken.length - 8} more`)
  }
  return result.broken.length === 0
}

async function writeReport(ok, mode) {
  const file = arg('report', '')
  if (!file) return
  let cfg = null
  try {
    cfg = await resolveConfig(root, 'build', 'production')
  } catch {}
  const { writeBuildReport } = await import('./lib/report.mjs')
  let cache = null
  try {
    const { inspectCache } = await import('./lib/cache-info.mjs')
    const stats = inspectCache(cacheDir)
    cache = {
      files: stats.files,
      bytes: stats.bytes,
      htmlFiles: stats.htmlFiles,
      htmlBytes: stats.htmlBytes,
      htmlGenerations: stats.htmlGenerations
    }
  } catch {}
  const written = writeBuildReport(path.resolve(file), {
    ok,
    mode,
    version: packageVersion(),
    node: process.version,
    cacheDir,
    cache,
    htmlCache: argv.includes('--html-cache') && !usesRolldown() && !argv.includes('--no-fast'),
    htmlCacheActive: lastHtmlCacheActive ?? undefined,
    htmlCacheStats: lastHtmlStats
      ? {
          hits: lastHtmlStats.hits,
          misses: lastHtmlStats.misses,
          saves: lastHtmlStats.saves,
          hitRate:
            lastHtmlStats.hits + lastHtmlStats.misses > 0
              ? Number(
                  (
                    lastHtmlStats.hits /
                    (lastHtmlStats.hits + lastHtmlStats.misses)
                  ).toFixed(4)
                )
              : 0
        }
      : undefined,
    htmlCacheDir: path.join(cacheDir, 'html'),
    treeshake: !argv.includes('--no-treeshake'),
    workers,
    workersSource: workerPlan.source,
    pages: cfg ? (limit > 0 ? Math.min(limit, cfg.pages.length) : cfg.pages.length) : 0,
    outDir: outDirOverride ? path.resolve(outDirOverride) : cfg?.outDir || '',
    highlight: noHighlight ? 'none' : argv.includes('--hljs') ? 'hljs' : 'shiki',
    totalSeconds: Number(((Date.now() - t0) / 1000).toFixed(2)),
    links: lastLinkResult
      ? {
          checked: lastLinkResult.checked,
          broken: lastLinkResult.broken.length,
          anchorsChecked: lastLinkResult.anchorsChecked,
          anchorsBroken: lastLinkResult.anchorsBroken
        }
      : undefined
  })
  if (!written) {
    console.error(`[vitepress-fast] failed to write report: ${path.resolve(file)}`)
  }
}

function runChild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, VITEPRESS_FAST_CACHE_DIR: cacheDir },
      stdio: 'inherit'
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

async function snapshotContext() {
  const cfg = await resolveConfig(root, 'build', 'production')
  const fingerprint = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, snapshotExtra, configDirOf(cfg), cfg.configDeps)
  return { cfg, fingerprint }
}

// A snapshot hit or a save-from-existing-dist exits without running the
// normal build path. Honour --check-links / --check-anchors here too,
// otherwise those flags would silently pass on cached output.
async function finishSnapshot(mode) {
  const requested = linkChecksRequested()
  const linksOk = !requested || (await checkOutputLinks())
  await writeReport(linksOk, mode)
  log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
  process.exit(linksOk ? 0 : 1)
}

// ── Sharded path (default) ──────────────────────────────────────────────
if (!argv.includes('--no-shard')) {
  let ctx = null
  if (snapshotMode && !outDirOverride) {
    ctx = await snapshotContext()
    if (!force && isSnapshotValid(snapshotDir, ctx.fingerprint)) {
      const btFile = path.join(repoRoot, '.buildtime')
      const bt = fs.existsSync(btFile)
        ? fs.readFileSync(btFile, 'utf8').trim()
        : new Date().toLocaleString('zh-CN')
      await restoreSnapshot(snapshotDir, ctx.cfg.outDir, bt)
      log(`snapshot HIT, restored ${ctx.cfg.outDir}`)
      await finishSnapshot('snapshot')
    }
  }

  if (argv.includes('--save-snapshot')) {
    ctx ||= await snapshotContext()
    const snapshotOut = outDirOverride ? path.resolve(outDirOverride) : ctx.cfg.outDir
    if (!fs.existsSync(snapshotOut)) throw new Error(`no dist to snapshot: ${snapshotOut}`)
    const btFile = path.join(repoRoot, '.buildtime')
    const bt = fs.existsSync(btFile)
      ? fs.readFileSync(btFile, 'utf8').trim()
      : new Date().toLocaleString('zh-CN')
    saveSnapshot(snapshotDir, snapshotOut, ctx.fingerprint, bt)
    log('snapshot saved from existing dist:', snapshotDir)
    await finishSnapshot('snapshot-save')
  }

  // Bundle once and render pages from it by default. Per-shard bundling emits
  // a different framework/Vue runtime for each page subset; after merge an SPA
  // navigation into another shard loads a second runtime and ClientOnly never
  // mounts (the page body is blank). Opt into the old path with --shard.
  //   --shard / --no-shared  legacy per-shard bundling
  //   --externalize          client shell once + per-shard page chunks + SSR
  const externalize = argv.includes('--externalize')
  const shardPath = argv.includes('--shard') || argv.includes('--no-shared')
  let shared =
    (!shardPath || argv.includes('--shared') || externalize) &&
    !argv.includes('--no-merge')
  if (shared) {
    try {
      const { loadInternalFns } = await import('./lib/internals.mjs')
      const internals = await loadInternalFns(cwd)
      if (!internals.bundle || !internals.renderPage) shared = false
      if (externalize && (!internals.createVitePressPlugin || !internals.APP_PATH)) shared = false
    } catch {
      shared = false
    }
  }

  const args = [path.join(here, shared ? 'shared-build.mjs' : 'shard-build.mjs')]
  const buildTimeFile = path.join(repoRoot, '.buildtime')
  const buildTime = fs.existsSync(buildTimeFile)
    ? fs.readFileSync(buildTimeFile, 'utf8').trim()
    : new Date().toLocaleString('zh-CN')
  args.push('--build-time', buildTime)
  const htmlStatsFile = argv.includes('--html-cache')
    ? path.join(os.tmpdir(), `vitepress-fast-html-stats-${process.pid}-${Date.now()}.json`)
    : ''
  // The child resolves its own site config, so it must see the same --root
  // the parent used (defaulting to cwd/docs otherwise builds the wrong site).
  args.push('--root', root)
  args.push('--cache-dir', cacheDir)
  if (!workerPlan.source.startsWith('auto')) args.push('--workers', String(workers))
  if (limit > 0) args.push('--limit', String(limit))
  if (noHighlight) args.push('--no-highlight')
  if (argv.includes('--hljs')) args.push('--hljs')
  if (argv.includes('--save-shiki-cache')) args.push('--save-shiki-cache')
  if (argv.includes('--cache-transforms')) args.push('--cache-transforms')
  if (argv.includes('--no-cache-transforms')) args.push('--no-cache-transforms')
  if (argv.includes('--profile')) args.push('--profile')
  if (argv.includes('--no-treeshake')) args.push('--no-treeshake')
  if (argv.includes('--no-fast')) args.push('--no-fast')
  if (argv.includes('--html-cache')) args.push('--html-cache')
  if (htmlStatsFile) args.push('--html-stats', htmlStatsFile)
  if (cacheMaxHtmlGenerations > 0) {
    args.push('--cache-max-html-generations', String(cacheMaxHtmlGenerations))
  }
  if (externalize && shared) args.push('--externalize')
  const concurrency = arg('concurrency', '')
  if (concurrency) args.push('--concurrency', concurrency)
  if (argv.includes('--keep')) args.push('--keep')
  if (argv.includes('--no-merge') && !shared) args.push('--no-merge')
  if (outDirOverride) args.push('--out-dir', outDirOverride)
  const searchIndex = arg('search-index', '')
  if (searchIndex) args.push('--search-index', searchIndex)

  log(
    `${
      externalize && shared ? 'externalized bundle' : shared ? 'shared bundle' : 'sharded build'
    }: ${describeWorkers(workerPlan)}, highlight ${
      noHighlight ? 'off (--no-highlight)' : argv.includes('--hljs') ? 'highlight.js (--hljs)' : 'shiki (default)'
    }`
  )
  const code = await runChild(args)
  if (htmlStatsFile) {
    lastHtmlStats = code === 0 ? readHtmlStats(htmlStatsFile) : null
    lastHtmlCacheActive = !!lastHtmlStats
    try {
      fs.unlinkSync(htmlStatsFile)
    } catch {}
    if (lastHtmlStats) {
      log(
        `html cache: ${lastHtmlStats.hits} hit, ${lastHtmlStats.misses} miss` +
          (lastHtmlStats.saves ? `, ${lastHtmlStats.saves} saved` : '')
      )
    }
  }
  const mode = externalize && shared ? 'externalized' : shared ? 'shared' : 'sharded'
  if (code !== 0) {
    await writeReport(false, mode)
    if (shared) log('shared build failed; pass --shard to retry with per-shard bundling (cross-shard SPA navigation will be unsafe)')
    process.exit(code)
  }
  const linksOk = !linkChecksRequested() || (await checkOutputLinks())
  await writeReport(linksOk, mode)
  if (!linksOk) process.exit(1)

  if (snapshotMode && !outDirOverride) {
    const after = await computeSnapshotFingerprint(repoRoot, ctx.cfg.srcDir, snapshotExtra, configDirOf(ctx.cfg), ctx.cfg.configDeps)
    if (after === ctx.fingerprint) {
      saveSnapshot(snapshotDir, ctx.cfg.outDir, after, fs.existsSync(path.join(repoRoot, '.buildtime'))
        ? fs.readFileSync(path.join(repoRoot, '.buildtime'), 'utf8').trim()
        : new Date().toLocaleString('zh-CN'))
      log('snapshot saved:', snapshotDir)
    } else {
      log('source changed during build; snapshot not updated')
    }
  }
  log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
  process.exit(0)
}

// ── Single-process path (--no-shard) ────────────────────────────────────
let build = vitepressModule.build
const vp = vitepressInfo(cwd)
let parallel = false
const noFast = argv.includes('--no-fast')
log(`vitepress ${vp.version}${vp.isV2 ? ' (rolldown)' : ''}`)

try {
  const cfg = await resolveConfig(root, 'build', 'production')
  // --out-dir must apply to the single-process path too, not just shards.
  if (outDirOverride) cfg.outDir = path.resolve(outDirOverride)
  const outDir = cfg.outDir
  const buildTimeFile = path.join(repoRoot, '.buildtime')
  const buildTime = fs.existsSync(buildTimeFile)
    ? fs.readFileSync(buildTimeFile, 'utf8').trim()
    : new Date().toLocaleString('zh-CN')
  const fingerprint = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, snapshotExtra, configDirOf(cfg), cfg.configDeps)

  const highlight = noHighlight ? 'none' : argv.includes('--hljs') ? 'hljs' : 'shiki'
  const treeshake = !argv.includes('--no-treeshake')
  if (argv.includes('--html-cache') && usesRolldown()) {
    log('html cache: disabled on VitePress 2 (Rolldown)')
  } else if (argv.includes('--html-cache') && noFast) {
    log('html cache: disabled by --no-fast')
  }
  const htmlCacheEnabled =
    argv.includes('--html-cache') && !usesRolldown() && !noFast
  let htmlCache = null
  let htmlFp = ''
  if (htmlCacheEnabled) {
    htmlFp = await computeHtmlFingerprint({
      cwd,
      pluginRoot: here,
      cfg,
      vp,
      highlight,
      treeshake
    })
    try {
      htmlCache = makeHtmlCache(cfg, path.join(cacheDir, 'html'), htmlFp, { buildTime })
      log(`html cache: on (fp=${htmlFp.slice(0, 12)})`)
    } catch (err) {
      log('html cache: unavailable (cache directory is not writable):', err?.message || err)
      htmlCache = null
    }
  }

  // VitePress' build() runs the client and server bundles sequentially. Patch
  // a copy to run them in parallel; with --html-cache the same copy also gets
  // the renderPage hook so the two optimizations can be combined.
  if (!argv.includes('--no-parallel') && !usesRolldown()) {
    try {
      const { createParallelBuild } = await import('./lib/parallel-build.mjs')
      build = (await createParallelBuild(htmlCache ? { htmlCache: true } : {})).build
      parallel = true
    } catch (err) {
      log('parallel client/server patch unavailable:', err?.message || err)
      if (htmlCache) {
        log('html cache: unavailable because the build patch did not apply')
        htmlCache = null
      }
    }
  } else if (htmlCache) {
    try {
      const { createHtmlCacheBuild } = await import('./lib/html-cache-build.mjs')
      build = (await createHtmlCacheBuild()).build
    } catch (err) {
      log('html cache patch unavailable:', err?.message || err)
      htmlCache = null
    }
  }
  if (parallel) log('parallel client/server build enabled')

  if (argv.includes('--save-snapshot')) {
    if (!fs.existsSync(outDir)) throw new Error(`no dist to snapshot: ${outDir}`)
    saveSnapshot(snapshotDir, outDir, fingerprint, buildTime)
    log('snapshot saved from existing dist:', snapshotDir)
    await finishSnapshot('snapshot-save')
  }

  if (snapshotMode && !force && isSnapshotValid(snapshotDir, fingerprint)) {
    await restoreSnapshot(snapshotDir, outDir, buildTime)
    const meta = readSnapshotMeta(snapshotDir)
    log(`snapshot HIT (${meta?.createdAt || 'unknown'}), restored ${outDir}`)
    await finishSnapshot('snapshot')
  }

  log(snapshotMode ? 'snapshot MISS; running full build' : 'no snapshot; running full build')
  await build(root, {
    onAfterConfigResolve(siteConfig) {
      // build() re-resolves the config; re-apply --out-dir to the real one.
      if (outDirOverride) siteConfig.outDir = path.resolve(outDirOverride)
      if (limit > 0) {
        siteConfig.pages = siteConfig.pages.slice(0, limit)
        siteConfig.ignoreDeadLinks = true
      }
      if (htmlCache) siteConfig.__vpFastHtmlCache = htmlCache
      // Keep highlight/treeshake/concurrency options effective under
      // --no-fast; `fast: false` only turns off the optimization patches.
      applyToSiteConfig(siteConfig, {
        profile: argv.includes('--profile'),
        fast: !noFast,
        highlight,
        saveShikiCache: argv.includes('--save-shiki-cache'),
        cacheTransforms: !noFast && !argv.includes('--no-cache-transforms'),
        cacheMaxEntries,
        treeshake,
        concurrency: buildConcurrency
      })
    }
  })

  lastHtmlCacheActive = !!htmlCache
  if (htmlCache) {
    lastHtmlStats = htmlCache.stats
    log(
      `html cache: ${htmlCache.stats.hits} hit, ${htmlCache.stats.misses} miss` +
        (htmlCache.stats.saves ? `, ${htmlCache.stats.saves} saved` : '')
    )
  }

  if (cacheMaxHtmlGenerations > 0 && htmlFp && lastHtmlCacheActive) {
    try {
      const pruned = pruneHtmlGenerations(cacheDir, {
        keep: cacheMaxHtmlGenerations,
        currentFp: htmlFp
      })
      if (pruned.removed > 0) {
        log(
          `html cache: pruned ${pruned.removed} old generation${
            pruned.removed === 1 ? '' : 's'
          } (${formatBytes(pruned.bytes)})`
        )
      }
    } catch (err) {
      log('html cache: prune failed (build result is still valid):', err?.message || err)
    }
  }

  const linksOk = !linkChecksRequested() || (await checkOutputLinks())
  await writeReport(linksOk, 'single')
  if (!linksOk) process.exitCode = 1

  if (snapshotMode) {
    const after = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, snapshotExtra, configDirOf(cfg), cfg.configDeps)
    if (after === fingerprint) {
      saveSnapshot(snapshotDir, outDir, after, buildTime)
      log('snapshot saved:', snapshotDir)
    } else {
      log('source changed during build; snapshot not updated')
    }
  }
  log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
} catch (err) {
  await writeReport(false, 'single')
  console.error(err?.stack || err)
  process.exitCode = 1
}

