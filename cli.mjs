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

const here = path.dirname(fileURLToPath(import.meta.url))
const cwd = process.cwd()
const require = createRequire(path.join(cwd, 'package.json'))
const argv = process.argv.slice(2)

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
  --shard                   legacy per-shard bundling
  --no-shared               same as --shard
  --shared                  force the shared-bundle path
  --no-shard                single-process build with parallel client/server
  --externalize             experimental: client shell once + page chunks
  --no-parallel             disable the parallel client/server patch
  --no-fast                 disable all build-time optimizations
  --no-treeshake            skip Rollup tree-shaking
  --search-index <file>     reuse a specific search index file
  --profile                 print per-hook timings
  --report <file>           write a JSON build report
  --check-links             fail when a page links to a missing page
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

Environment
  VITEPRESS_FAST_WORKERS        worker count when --workers is absent
  VITEPRESS_FAST_CACHE_DIR      cache location
  VITEPRESS_FAST_DEBUG          print cache hit/miss counters
  VITEPRESS_FAST_TMP            shard temp directory
  VITEPRESS_FAST_EXTERNALIZED=1 same as --externalize
`)
}

if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
  printHelp()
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

// `serve` never builds: it only needs a directory, so it runs before VitePress
// is imported (and works even in a checkout without VitePress installed).
if (argv[0] === 'serve') {
  const { startServer } = await import('./serve.mjs')
  const dir = path.resolve(arg('dir', path.join(cwd, 'docs', '.vitepress', 'dist')))
  if (!fs.existsSync(dir)) {
    console.error(`[vitepress-fast] no such directory: ${dir}`)
    process.exit(1)
  }
  const port = requireInt('port', arg('port', '4173'), 1, 65535)
  await startServer(dir, {
    port,
    host: arg('host', '127.0.0.1'),
    base: arg('base', '/')
  })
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
  'force', 'check-links'
])
const BUILD_VALUE = new Set([
  'root', 'repo', 'workers', 'limit', 'out-dir', 'concurrency', 'search-index',
  'snapshot-dir', 'report', 'cache-dir', 'cache-max-entries'
])
for (let i = 0; i < argv.length; i++) {
  const token = argv[i]
  if (!token.startsWith('-')) continue
  if (token.startsWith('--')) {
    const name = token.slice(2)
    if (!BUILD_BOOLEAN.has(name) && !BUILD_VALUE.has(name)) {
      console.error(`[vitepress-fast] unknown option: --${name}`)
      process.exit(1)
    }
    if (BUILD_VALUE.has(name)) {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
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
const noHighlight = argv.includes('--no-highlight')
const snapshotDir = path.resolve(arg('snapshot-dir', path.join(here, 'snapshot')))
const pluginTag = makePluginTag()
const configDirOf = (cfg) => (cfg.configPath ? path.dirname(cfg.configPath) : '')

const t0 = Date.now()
const log = (...p) => console.log(`[vitepress-fast +${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...p)

let lastLinkResult = null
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
    cleanUrls: !!cfg.cleanUrls
  })
  lastLinkResult = result
  log(`links: ${result.checked} checked, ${result.broken.length} broken`)
  for (const item of result.broken.slice(0, 8)) {
    console.error(`[vitepress-fast] broken link: ${item.page} -> ${item.href}`)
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
  writeBuildReport(path.resolve(file), {
    ok,
    mode,
    workers,
    workersSource: workerPlan.source,
    pages: cfg?.pages.length || 0,
    outDir: outDirOverride ? path.resolve(outDirOverride) : cfg?.outDir || '',
    highlight: noHighlight ? 'none' : argv.includes('--hljs') ? 'hljs' : 'shiki',
    totalSeconds: Number(((Date.now() - t0) / 1000).toFixed(2)),
    links: lastLinkResult
      ? { checked: lastLinkResult.checked, broken: lastLinkResult.broken.length }
      : undefined
  })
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
  const fingerprint = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, [pluginTag], configDirOf(cfg))
  return { cfg, fingerprint }
}

// ── Sharded path (default) ──────────────────────────────────────────────
if (!argv.includes('--no-shard')) {
  let ctx = null
  if (snapshotMode && !outDirOverride) {
    ctx = await snapshotContext()
    if (!force && isSnapshotValid(snapshotDir, ctx.fingerprint)) {
      const btFile = path.join(repoRoot, '.buildtime')
      const bt = fs.existsSync(btFile) ? fs.readFileSync(btFile, 'utf8').trim() : undefined
      await restoreSnapshot(snapshotDir, ctx.cfg.outDir, bt)
      log(`snapshot HIT, restored ${ctx.cfg.outDir}`)
      log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
      process.exit(0)
    }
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
  if (argv.includes('--html-cache')) args.push('--html-cache')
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
  const mode = externalize && shared ? 'externalized' : shared ? 'shared' : 'sharded'
  if (code !== 0) {
    await writeReport(false, mode)
    if (shared) log('shared build failed; pass --shard to retry with per-shard bundling (cross-shard SPA navigation will be unsafe)')
    process.exit(code)
  }
  const linksOk = !argv.includes('--check-links') || (await checkOutputLinks())
  await writeReport(linksOk, mode)
  if (!linksOk) process.exit(1)

  if (snapshotMode && !outDirOverride) {
    const after = await computeSnapshotFingerprint(repoRoot, ctx.cfg.srcDir, [pluginTag], configDirOf(ctx.cfg))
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
if (!argv.includes('--no-parallel') && !usesRolldown()) {
  try {
    const { createParallelBuild } = await import('./lib/parallel-build.mjs')
    build = (await createParallelBuild()).build
    parallel = true
  } catch (err) {
    log('parallel client/server patch unavailable:', err?.message || err)
  }
}
const noFast = argv.includes('--no-fast')
if (parallel) log('parallel client/server build enabled')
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
  const fingerprint = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, [pluginTag], configDirOf(cfg))

  if (argv.includes('--save-snapshot')) {
    if (!fs.existsSync(outDir)) throw new Error(`no dist to snapshot: ${outDir}`)
    saveSnapshot(snapshotDir, outDir, fingerprint, buildTime)
    log('snapshot saved from existing dist:', snapshotDir)
    log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
    process.exit(0)
  }

  if (snapshotMode && !force && isSnapshotValid(snapshotDir, fingerprint)) {
    await restoreSnapshot(snapshotDir, outDir, buildTime)
    const meta = readSnapshotMeta(snapshotDir)
    log(`snapshot HIT (${meta?.createdAt || 'unknown'}), restored ${outDir}`)
    log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
    process.exit(0)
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
      if (!noFast)
        applyToSiteConfig(siteConfig, {
          profile: false,
          fast: true,
          highlight: noHighlight ? 'none' : argv.includes('--hljs') ? 'hljs' : 'shiki',
          saveShikiCache: argv.includes('--save-shiki-cache')
        })
    }
  })

  const linksOk = !argv.includes('--check-links') || (await checkOutputLinks())
  await writeReport(linksOk, 'single')
  if (!linksOk) process.exitCode = 1

  if (snapshotMode) {
    const after = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, [pluginTag], configDirOf(cfg))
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
