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

const vitepressModule = await import(pathToFileURL(require.resolve('vitepress')).href)
const { resolveConfig } = vitepressModule

const root = path.resolve(arg('root', path.join(cwd, 'docs')))
const repoRoot = path.resolve(arg('repo', cwd))
const snapshotMode = argv.includes('--snapshot') && !argv.includes('--no-snapshot')
const force = argv.includes('--force')
const limit = requireInt('limit', arg('limit', '0'), 0, 1000000)
const outDirOverride = arg('out-dir', '')
const workersRaw = arg('workers', '')
if (workersRaw !== '') requireInt('workers', workersRaw, 1, 64)
const workerPlan = resolveWorkers(workersRaw)
const workers = workerPlan.workers
const noHighlight = argv.includes('--no-highlight')
const snapshotDir = path.resolve(arg('snapshot-dir', path.join(here, 'snapshot')))
const pluginTag = makePluginTag()

const t0 = Date.now()
const log = (...p) => console.log(`[vitepress-fast +${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...p)

function runChild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

async function snapshotContext() {
  const cfg = await resolveConfig(root, 'build', 'production')
  const fingerprint = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, [pluginTag])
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
  if (code !== 0) {
    if (shared) log('shared build failed; pass --shard to retry with per-shard bundling (cross-shard SPA navigation will be unsafe)')
    process.exit(code)
  }

  if (snapshotMode && !outDirOverride) {
    const after = await computeSnapshotFingerprint(repoRoot, ctx.cfg.srcDir, [pluginTag])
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
  const fingerprint = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, [pluginTag])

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

  if (snapshotMode) {
    const after = await computeSnapshotFingerprint(repoRoot, cfg.srcDir, [pluginTag])
    if (after === fingerprint) {
      saveSnapshot(snapshotDir, outDir, after, buildTime)
      log('snapshot saved:', snapshotDir)
    } else {
      log('source changed during build; snapshot not updated')
    }
  }
  log('TOTAL', ((Date.now() - t0) / 1000).toFixed(2), 's')
} catch (err) {
  console.error(err?.stack || err)
  process.exitCode = 1
}
