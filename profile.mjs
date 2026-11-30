// Benchmark/profiling harness for VitePress builds.
// Usage:
//   node --max-old-space-size=8192 profile.mjs \
//     --limit 50 [--disable pluginA,pluginB] [--concurrency 64] [--tag name]
//
// It calls the real VitePress build() with onAfterConfigResolve, so the site config,
// theme, aliases and content are identical to `npm run docs:build`.

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { applyToSiteConfig } from './index.mjs'
import { createParallelBuild } from './lib/parallel-build.mjs'

const require = createRequire(path.join(process.cwd(), 'package.json'))
const vitepress = await import(pathToFileURL(require.resolve('vitepress')).href)
let build = vitepress.build

const argv = process.argv.slice(2)
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const limit = Number(arg('limit', '0')) || 0
const concurrency = Number(arg('concurrency', '0')) || 0
const tag = arg('tag', 'profile')
const disabled = String(arg('disable', ''))
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const noMarkdownConfig = disabled.includes('markdown-config')
const noMath = disabled.includes('math')
const fast = argv.includes('--fast')
const noMinify = argv.includes('--no-minify')
const noHighlight = argv.includes('--no-highlight')
const noTransformCache = argv.includes('--no-transform-cache')
const fastHighlight = argv.includes('--fast-highlight')
const maxParallel = Number(arg('max-parallel', '0')) || 0
const noTreeshake = argv.includes('--no-treeshake')
const ignoreDeadLinks = argv.includes('--ignore-dead-links')
const rollupCache = argv.includes('--rollup-cache')
let sharedRollupCache = null

const t0 = Date.now()
const cpu0 = process.cpuUsage()
const log = (...parts) =>
  console.log(`[vitepress-fast:${tag} +${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...parts)

if (argv.includes('--parallel')) {
  build = (await createParallelBuild()).build
  log('USING parallel client/server build')
}

const stats = new Map()
function record(plugin, hook, ms) {
  const key = `${plugin}#${hook}`
  const e = stats.get(key) || { ms: 0, calls: 0 }
  e.ms += ms
  e.calls++
  stats.set(key, e)
}
function wrapHook(pluginName, hookName, target, key) {
  const original = target[key]
  if (typeof original !== 'function') return
  target[key] = function (...args) {
    const start = performance.now()
    try {
      const result = original.apply(this, args)
      if (result && typeof result.then === 'function') {
        return result.finally(() => record(pluginName, hookName, performance.now() - start))
      }
      record(pluginName, hookName, performance.now() - start)
      return result
    } catch (e) {
      record(pluginName, hookName, performance.now() - start)
      throw e
    }
  }
}
function wrapPlugin(plugin, depth = 0) {
  if (!plugin || depth > 4) return
  if (Array.isArray(plugin)) {
    plugin.forEach((p) => wrapPlugin(p, depth + 1))
    return
  }
  const name = plugin.name || 'anonymous'
  for (const hook of [
    'config',
    'configResolved',
    'options',
    'buildStart',
    'resolveId',
    'load',
    'transform',
    'renderChunk',
    'generateBundle',
    'writeBundle',
    'closeBundle',
    'buildEnd'
  ]) {
    if (typeof plugin[hook] === 'function') wrapHook(name, hook, plugin, hook)
    else if (plugin[hook] && typeof plugin[hook].handler === 'function')
      wrapHook(name, hook, plugin[hook], 'handler')
  }
}

let buildNo = 0
const origBuildEndRef = { fn: null }

function onAfterConfigResolve(cfg) {
  log('config resolved, pages =', cfg.pages.length, 'concurrency =', cfg.buildConcurrency)
  const vite = cfg.vite || cfg.userConfig?.vite || {}
  cfg.vite = vite
  if (!vite.plugins) vite.plugins = []
  const pluginNames = () =>
    vite.plugins.flat(Infinity).map((p) => p?.name || 'anonymous').join(', ')
  log('config keys:', Object.keys(cfg).join(','))
  log('vite plugins:', pluginNames() || '(none)')
  log(
    'userConfig.vite plugins:',
    (cfg.userConfig?.vite?.plugins || [])
      .flat(Infinity)
      .map((p) => p?.name || 'anonymous')
      .join(', ') || '(none)'
  )
  log('vite === userConfig.vite ?', cfg.vite === cfg.userConfig?.vite)

  if (limit > 0) {
    cfg.pages = cfg.pages.slice(0, limit)
    cfg.ignoreDeadLinks = true
    log('LIMIT pages to', cfg.pages.length, '(dead-link check disabled for subset)')
  }
  if (ignoreDeadLinks) {
    cfg.ignoreDeadLinks = true
    log('IGNORE dead links')
  }
  if (concurrency > 0) {
    cfg.buildConcurrency = concurrency
    log('SET buildConcurrency =', concurrency)
  }
  if (noMarkdownConfig) {
    cfg.markdown.config = () => {}
    log('DISABLE markdown.config (diagnostic only)')
  }
  if (noMath) {
    cfg.markdown.math = false
    log('DISABLE markdown.math (diagnostic only)')
  }
  if (noHighlight) {
    const esc = (s) =>
      String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    cfg.markdown.highlight = (str) => esc(str)
    const origConfig = cfg.markdown.config
    cfg.markdown.config = (md) => {
      if (origConfig) origConfig(md)
      const fence = md.renderer.rules.fence
      md.renderer.rules.fence = (...args) => fence(...args).replace('<pre>', '<pre v-pre>')
    }
    log('DISABLE shiki highlighting (diagnostic only)')
  }
  if (disabled.length) {
    const before = vite.plugins.flat(Infinity).length
    vite.plugins = vite.plugins.flat(Infinity).filter((p) => !disabled.includes(p?.name))
    log('DISABLE vite plugins', disabled.join(','), `${before} -> ${vite.plugins.length}`)
  }

  if (fast) {
    vite.plugins = vite.plugins.filter((p) => p?.name !== 'vitepress-fast')
    applyToSiteConfig(cfg, {
      profile: false,
      cacheTransforms: !noTransformCache,
      fastHighlight,
      fastStatic: argv.includes('--fast-static')
    })
    log(
      'APPLIED vitepress-fast config optimizations',
      noTransformCache ? '(transform cache disabled)' : '',
      fastHighlight ? '(highlight.js)' : ''
    )
  }
  if (maxParallel || noTreeshake) {
    cfg.vite.build ||= {}
    cfg.vite.build.rollupOptions ||= {}
    if (maxParallel) cfg.vite.build.rollupOptions.maxParallelFileOps = maxParallel
    if (noTreeshake) cfg.vite.build.rollupOptions.treeshake = false
    log('ROLLUP options', { maxParallel, noTreeshake })
  }
  if (rollupCache) {
    sharedRollupCache ||= {}
    cfg.vite.build ||= {}
    cfg.vite.build.rollupOptions ||= {}
    cfg.vite.build.rollupOptions.cache = sharedRollupCache
    log('ENABLED shared Rollup cache')
  }

  vite.plugins.forEach((p) => wrapPlugin(p))

  vite.plugins.push({
    name: 'vitepress-fast:phase-probe',
    enforce: 'post',
    configResolved(resolved) {
      log(
        'resolved cache:',
        resolved.build?.rollupOptions?.cache
          ? `${Object.keys(resolved.build.rollupOptions.cache).length} keys`
          : 'none'
      )
    },
    buildStart() {
      buildNo++
      log(`vite buildStart #${buildNo}`)
    },
    buildEnd(err) {
      log(`vite buildEnd #${buildNo}`, err ? `ERROR ${err.message}` : 'ok')
    },
    closeBundle() {
      log(`vite closeBundle #${buildNo} (bundle output written)`)
    }
  })

  origBuildEndRef.fn = cfg.buildEnd
  cfg.buildEnd = async function (...args) {
    log('siteConfig.buildEnd -> rendering pages + sitemap are done')
    if (typeof origBuildEndRef.fn === 'function') return origBuildEndRef.fn.apply(this, args)
  }
}

function dumpStats() {
  const rows = [...stats.entries()]
    .map(([key, v]) => ({ key, ms: Math.round(v.ms), calls: v.calls }))
    .sort((a, b) => b.ms - a.ms)
  console.log('\n=== plugin hook timings (ms), sorted ===')
  for (const r of rows.slice(0, 40)) {
    console.log(`${String(r.ms).padStart(8)} ms  ${String(r.calls).padStart(6)}x  ${r.key}`)
  }
  const total = rows.reduce((s, r) => s + r.ms, 0)
  console.log(`hook total: ${(total / 1000).toFixed(2)} s`)
}

try {
  await build(process.cwd(), {
    onAfterConfigResolve,
    ...(noMinify ? { minify: false } : {})
  })
  dumpStats()
  const cpu = process.cpuUsage(cpu0)
  log(
    `BUILD COMPLETE (cpu ${((cpu.user + cpu.system) / 1e6).toFixed(2)}s; user ${(
      cpu.user / 1e6
    ).toFixed(2)}s system ${(cpu.system / 1e6).toFixed(2)}s)`
  )
  if (sharedRollupCache) {
    try {
      log(
        'rollup cache JSON size:',
        (JSON.stringify(sharedRollupCache).length / 1024 / 1024).toFixed(1),
        'MB',
        'keys:',
        Object.keys(sharedRollupCache).join(','),
        'type:',
        sharedRollupCache?.constructor?.name,
        'size:',
        sharedRollupCache?.size
      )
    } catch (e) {
      log('rollup cache not serializable:', e.message)
    }
  }
} catch (e) {
  dumpStats()
  log('BUILD FAILED:', e?.stack || e)
  process.exitCode = 1
}
