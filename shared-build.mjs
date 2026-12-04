// Build the client/server bundles once, then render page shards in parallel
// from that shared bundle.
//
// The regular sharded path re-bundles the app in every worker; on a large site
// that is the biggest fixed cost (Rolldown has to transform every page module
// N times). Here the parent bundles once, writes the SSR app and the client
// assets, and the render workers only run Vue SSR and write HTML. There is no
// per-shard dist and no merge step, so the output also has a single app chunk
// and a single metadata chunk.
//
// Falls back to shard-build.mjs when the VitePress internals do not match.

import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { resolveWorkers } from './lib/workers.mjs'
import { vitepressInfo } from './lib/vp-compat.mjs'
import { loadInternalFns } from './lib/internals.mjs'
import { searchSourceFingerprint } from './lib/search-fingerprint.mjs'
import { computeHtmlFingerprint } from './lib/html-fingerprint.mjs'
import { collectHtmlStats, writeHtmlStats } from './lib/html-stats.mjs'
import { pruneHtmlGenerations } from './lib/cache-info.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cwd = process.cwd()
process.env.NODE_ENV = 'production'
const require = createRequire(path.join(cwd, 'package.json'))
const vp = vitepressInfo(cwd)
const { resolveConfig } = await import(pathToFileURL(require.resolve('vitepress')).href)

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}

const workerPlan = resolveWorkers(arg('workers', ''))
const workers = workerPlan.workers
const limit = Number(arg('limit', '0')) || 0
const searchIndexArg = arg('search-index', '')
const noHighlight = argv.includes('--no-highlight')
const hljs = argv.includes('--hljs')
const saveShikiCache = argv.includes('--save-shiki-cache')
const keep = argv.includes('--keep')
const noFast = argv.includes('--no-fast')
const htmlCache = argv.includes('--html-cache') && !noFast
const htmlStatsFile = arg('html-stats', '')
const buildTime = arg('build-time', '')
const cacheMaxHtmlGenerations = Math.max(
  0,
  Math.floor(Number(arg('cache-max-html-generations', '0')) || 0)
)
const profile = argv.includes('--profile')
const noTreeshake = argv.includes('--no-treeshake')
const cacheTransforms = argv.includes('--cache-transforms')
  ? true
  : argv.includes('--no-cache-transforms')
    ? false
    : undefined
const concurrency = Number(arg('concurrency', '0')) || 0
const siteRoot = path.resolve(arg('root', path.join(cwd, 'docs')))
const buildCacheDir = path.resolve(
  arg('cache-dir', process.env.VITEPRESS_FAST_CACHE_DIR || path.join(cwd, 'node_modules', '.cache', 'vitepress-fast'))
)
process.env.VITEPRESS_FAST_CACHE_DIR = buildCacheDir

const t0 = Date.now()
const log = (...p) => console.log(`[shared +${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...p)

const cfg = await resolveConfig(siteRoot, 'build', 'production')
const outDir = arg('out-dir', '') ? path.resolve(arg('out-dir', '')) : cfg.outDir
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
      treeshake: !noTreeshake
    })
    log(`html cache: on (fp=${htmlFp.slice(0, 12)})`)
  }
}
const shikiCacheFile = saveShikiCache
  ? path.join(buildCacheDir, 'shiki-cache.json.gz')
  : ''
const workRoot = path.join(
  process.env.VITEPRESS_FAST_TMP || path.join(cwd, '.build-tmp'),
  `vp-shared-${process.pid}-${Date.now()}`
)
const tempDir = path.join(workRoot, 'temp')
const cacheDir = path.join(workRoot, 'cache')
fs.mkdirSync(workRoot, { recursive: true })
if (process.env.VITEPRESS_FAST_TMP) {
  try {
    fs.symlinkSync(
      path.join(cwd, 'node_modules'),
      path.join(workRoot, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
  } catch {}
}
fs.mkdirSync(tempDir, { recursive: true })
fs.mkdirSync(cacheDir, { recursive: true })

// Cover the whole pipeline: a failure while resolving config, precomputing
// the index, bundling, or deriving state must not leave a temp tree behind.
try {
const allPages = cfg.pages.slice()
cfg.pages = limit > 0 ? allPages.slice(0, limit) : allPages
cfg.ignoreDeadLinks = true
cfg.outDir = outDir
cfg.tempDir = tempDir
cfg.cacheDir = cacheDir

// ── full search index (the bundle must contain every page's entries) ───────
const packagedIndex = path.join(
  buildCacheDir,
  vp.isV2 ? 'search-index.v2.json' : 'search-index.json'
)
const packagedMeta = path.join(
  buildCacheDir,
  vp.isV2 ? 'search-index.v2.meta.json' : 'search-index.meta.json'
)
// Read a cache written by an older version in the package directory; new
// results always go to the configured location.
const legacyIndex = path.join(here, 'cache', path.basename(packagedIndex))
const legacyMeta = path.join(here, 'cache', path.basename(packagedMeta))
const packagedIndexRead = fs.existsSync(packagedIndex) ? packagedIndex : legacyIndex
const packagedMetaRead = fs.existsSync(packagedMeta) ? packagedMeta : legacyMeta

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

let indexFile = searchIndexArg ? path.resolve(searchIndexArg) : ''
if (!indexFile && limit === 0 && fs.existsSync(packagedIndexRead) && fs.existsSync(packagedMetaRead)) {
  try {
    const meta = JSON.parse(fs.readFileSync(packagedMetaRead, 'utf8'))
    if (
      meta.fingerprint &&
      meta.vitepress === vp.version &&
      meta.fingerprint === await searchSourceFingerprint(cfg)
    ) {
      indexFile = packagedIndexRead
      log(`search index: packaged index is up to date (vitepress ${vp.version})`)
    }
  } catch {}
}
if (!indexFile) {
  indexFile = path.join(workRoot, 'search-index.json')
  log('search index: generating for the whole site...')
  await runSearchPrecompute(indexFile)
  if (limit === 0) {
    const indexTmp = `${packagedIndex}.${process.pid}.tmp`
    try {
      fs.mkdirSync(buildCacheDir, { recursive: true })
      // Copy-then-rename so an interrupted build cannot leave a truncated
      // index that the next run would parse as a valid cache.
      fs.copyFileSync(indexFile, indexTmp)
      fs.renameSync(indexTmp, packagedIndex)
      const metaTmp = `${packagedMeta}.${process.pid}.tmp`
      try {
        fs.writeFileSync(
          metaTmp,
          JSON.stringify({
            fingerprint: await searchSourceFingerprint(cfg),
            vitepress: vp.version,
            generatedAt: new Date().toISOString()
          })
        )
        fs.renameSync(metaTmp, packagedMeta)
      } catch (err) {
        try {
          fs.rmSync(metaTmp, { force: true })
        } catch {}
        throw err
      }
    } catch {
      try {
        fs.rmSync(indexTmp, { force: true })
      } catch {}
    }
  }
}
cfg.__vpFastSearchIndex = JSON.parse(fs.readFileSync(indexFile, 'utf8'))

// ── apply build options before the single bundle ───────────────────────────
const { applyToSiteConfig } = await import('./index.mjs')
if (saveShikiCache) process.env.VITEPRESS_FAST_SHIKI_CACHE_OUT = shikiCacheFile
// Register the plugin even under --no-fast so explicit output choices
// (highlight mode, treeshake, concurrency) are still honored; `fast: false`
// disables the optimization patches.
applyToSiteConfig(cfg, {
  fast: !noFast,
  highlight: noHighlight ? 'none' : hljs ? 'hljs' : 'shiki',
  saveShikiCache: noFast ? false : saveShikiCache,
  profile,
  ...(cacheTransforms === undefined || noFast ? {} : { cacheTransforms }),
  ...(noTreeshake ? { treeshake: false } : {}),
  ...(concurrency > 0 ? { concurrency } : {})
})
if (noFast) log('--no-fast: optimization patches disabled')

const internals = await loadInternalFns(cwd)
if (!internals.bundle || !internals.renderPage) {
  throw new Error('vitepress-fast: shared bundle internals unavailable')
}

log(
  `pages=${cfg.pages.length} workers=${workers} (${workerPlan.source}) vitepress=${vp.version}${
    vp.isV2 ? ' rolldown' : ''
  } highlight=${noHighlight ? 'off' : hljs ? 'hljs' : 'shiki'} out=${outDir}`
)

// ── externalized two-build pipeline (prototype) ────────────────────────────
// Build the client app/theme shell once, build page chunks per shard with the
// shell externalized, then build the SSR bundle. The caller renders with the
// same worker/state machinery as `--shared`.
async function buildExternalized() {
  const viteMod = await import(pathToFileURL(require.resolve('vite')).href)
  const vite = viteMod.build ? viteMod : viteMod.default
  const pageToHashMap = Object.create(null)
  const clientJSMap = Object.create(null)
  const shellDir = path.join(workRoot, 'shell')
  const pagesRoot = path.join(workRoot, 'pages')
  fs.mkdirSync(shellDir, { recursive: true })
  fs.mkdirSync(pagesRoot, { recursive: true })
  const outputNames = {
    entryFileNames: `${cfg.assetsDir}/[name].[hash].js`,
    chunkFileNames: `${cfg.assetsDir}/chunks/[name].[hash].js`,
    assetFileNames: `${cfg.assetsDir}/[name].[hash].[ext]`
  }
  const importPath = (fileName) =>
    `./${path.posix.relative(cfg.assetsDir, fileName.replace(/\\/g, '/'))}`
  const normalize = (p) => String(p).replace(/\\/g, '/').toLowerCase()

  const shell = await vite.build({
    root: cfg.srcDir,
    configFile: false,
    logLevel: 'warn',
    plugins: [await internals.createVitePressPlugin(cfg, false, pageToHashMap, clientJSMap)],
    build: {
      outDir: shellDir,
      emptyOutDir: true,
      cssCodeSplit: false,
      minify: 'esbuild',
      rollupOptions: {
        input: { app: path.resolve(internals.APP_PATH, 'index.js') },
        preserveEntrySignatures: 'allow-extension',
        output: { ...outputNames, minifyInternalExports: false }
      }
    }
  })
  const shellOutput = shell.output || []
  const moduleToChunk = new Map()
  const exportToChunk = new Map()
  for (const c of shellOutput) {
    if (c.type !== 'chunk') continue
    for (const id of Object.keys(c.modules || {})) moduleToChunk.set(normalize(id), c.fileName)
    for (const name of c.exports || []) if (!exportToChunk.has(name)) exportToChunk.set(name, c.fileName)
  }
  log(`externalized: shell ${shellOutput.length} outputs, ${moduleToChunk.size} modules`)

  const shards = Array.from({ length: workers }, (_, i) =>
    cfg.pages.filter((_, idx) => idx % workers === i)
  )
  const pageOutputsByShard = Array.from({ length: workers }, () => [])
  await Promise.all(
    shards.map(async (shardPages, i) => {
      const input = {}
      for (const p of shardPages) {
        const alias = cfg.rewrites.map[p] || p
        input[alias.replace(/\//g, '_')] = path.resolve(cfg.srcDir, p)
      }
      const externalize = {
        name: 'vp-externalize-shell',
        enforce: 'pre',
        async resolveId(id, importer) {
          const r = await this.resolve(id, importer, { skipSelf: true })
          if (r && moduleToChunk.has(normalize(r.id))) return { id: r.id, external: true }
          return null
        },
        generateBundle(_options, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk') continue
            chunk.code = chunk.code.replace(
              /import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g,
              (match, names, spec) => {
                const file = moduleToChunk.get(normalize(spec))
                if (!file) return match
                const groups = new Map()
                for (const raw of names.split(',')) {
                  const part = raw.trim()
                  if (!part) continue
                  const [orig, alias] = part.split(/\s+as\s+/).map((s) => s.trim())
                  const target = importPath(exportToChunk.get(orig) || file)
                  if (!groups.has(target)) groups.set(target, [])
                  groups.get(target).push(alias ? `${orig} as ${alias}` : orig)
                }
                return [...groups]
                  .map(([f, list]) => `import { ${list.join(', ')} } from "${f}"`)
                  .join('\n')
              }
            )
          }
        }
      }
      const res = await vite.build({
        root: cfg.srcDir,
        configFile: false,
        logLevel: 'warn',
        plugins: [
          externalize,
          await internals.createVitePressPlugin(cfg, false, pageToHashMap, clientJSMap)
        ],
        build: {
          outDir: path.join(pagesRoot, `s${i}`),
          emptyOutDir: true,
          cssCodeSplit: false,
          minify: 'esbuild',
          rollupOptions: {
            input,
            preserveEntrySignatures: 'allow-extension',
            output: outputNames
          }
        }
      })
      pageOutputsByShard[i].push(...(res.output || []))
    })
  )
  const pageOutputs = pageOutputsByShard.flat()

  const serverInput = { app: path.resolve(internals.APP_PATH, 'ssr.js') }
  for (const p of cfg.pages) {
    const alias = cfg.rewrites.map[p] || p
    serverInput[alias.replace(/\//g, '_')] = path.resolve(cfg.srcDir, p)
  }
  const server = await vite.build({
    root: cfg.srcDir,
    configFile: false,
    logLevel: 'warn',
    plugins: [await internals.createVitePressPlugin(cfg, true, pageToHashMap, clientJSMap)],
    ssr: { noExternal: ['vitepress', '@docsearch/css', '@xterm/xterm', '@xterm/addon-fit'] },
    build: {
      ssr: true,
      outDir: tempDir,
      emptyOutDir: true,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: {
        input: serverInput,
        preserveEntrySignatures: 'allow-extension',
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: '[name].[hash].js',
          assetFileNames: `${cfg.assetsDir}/[name].[hash].[ext]`
        }
      }
    }
  })

  // Copy shell + page outputs into the final dist.
  for (const [dir, outs] of [
    [shellDir, shellOutput],
    ...shards.map((_, i) => [path.join(pagesRoot, `s${i}`), pageOutputsByShard[i]])
  ]) {
    for (const o of outs) {
      const src = path.join(dir, o.fileName)
      if (!fs.existsSync(src)) continue
      const dest = path.join(outDir, o.fileName)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(src, dest)
    }
  }

  // Page chunks' `imports` still contain the external ids; rewrite them so the
  // preload links point at the shell chunks.
  for (const o of pageOutputs) {
    if (o.type !== 'chunk') continue
    const mapImports = (ids) =>
      [...new Set((ids || []).map((id) => moduleToChunk.get(normalize(id))).filter(Boolean))].map(
        importPath
      )
    o.imports = mapImports(o.imports)
    o.dynamicImports = mapImports(o.dynamicImports)
  }

  return {
    clientResult: { output: [...shellOutput, ...pageOutputs] },
    serverResult: { output: server.output || [] },
    pageToHashMap
  }
}

// ── bundle once ────────────────────────────────────────────────────────────
fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
const pageMetaMap = Object.create(null)
const tb = Date.now()
const externalized =
  argv.includes('--externalize') || process.env.VITEPRESS_FAST_EXTERNALIZED === '1'
let clientResult, serverResult, pageToHashMap
if (externalized) {
  ;({ clientResult, serverResult, pageToHashMap } = await buildExternalized())
} else {
  ;({ clientResult, serverResult, pageToHashMap } = await internals.bundle(
    cfg,
    {},
    pageMetaMap
  ))
}
log(`bundle: ${((Date.now() - tb) / 1000).toFixed(2)}s`)

// ── derive the render state once, share it with every render worker ────────
const resultOutput = (cfg.mpa ? serverResult : clientResult)?.output || []
const clientOutput = clientResult?.output || []
const appChunk = clientOutput.find(
  (c) => c.type === 'chunk' && c.isEntry && c.facadeModuleId?.endsWith('.js')
)
const cssChunk = resultOutput.find(
  (c) => c.type === 'asset' && c.fileName.endsWith('.css')
)
const isDefaultTheme = resultOutput.some(
  (c) => c.type === 'chunk' && c.moduleIds?.some((id) => id.includes('client/theme-default'))
)
const relativeBase = /^\.{1,2}\//.test(cfg.site.base || '/')
const assetsBase =
  cfg.assetsBase ?? (relativeBase ? '/__VP_BASE__/' : cfg.site.base || '/')
const assets = resultOutput
  .filter((c) => c.type === 'asset' && !c.fileName.endsWith('.css'))
  .map((c) => assetsBase + c.fileName)
const additionalHeadTags = []
if (isDefaultTheme) {
  const fontURL = assets.find((f) => /inter-roman-latin\.[\w-]+\.woff2/.test(f))
  if (fontURL) {
    additionalHeadTags.push([
      'link',
      { rel: 'preload', href: fontURL, as: 'font', type: 'font/woff2', crossorigin: '' }
    ])
  }
}
// applyToSiteConfig injected the --hljs stylesheet link into cfg.site.head in
// this process. Render workers rebuild config from scratch without that hook,
// and renderPage reads site.head at render time, so carry the link through the
// shared state or every page loses its code-highlighting CSS.
for (const tag of cfg.site?.head || []) {
  if (Array.isArray(tag) && /vitepress-fast-hljs\.css$/.test(String(tag[1]?.href || ''))) {
    additionalHeadTags.push(tag)
  }
}
const metadataScript = await internals.generateMetadataScript(pageToHashMap, cfg)

// Only the fields `renderPage` / `resolvePageImports` read are serialized.
const reduceChunk = (c) =>
  c && {
    type: c.type,
    fileName: c.fileName,
    name: c.name,
    isEntry: c.isEntry,
    facadeModuleId: c.facadeModuleId,
    imports: c.imports,
    dynamicImports: c.dynamicImports,
    // MPA renderPage reads matchingChunk.code to inline the page module;
    // dropping it makes MPA builds throw. Keep it only for MPA to avoid
    // inflating the shared state file for normal SPA sites.
    ...(cfg.mpa && c.type === 'chunk' ? { code: c.code } : {})
  }
const state = {
  clientOutput: clientOutput.map(reduceChunk),
  appChunk: reduceChunk(appChunk),
  cssChunk: cssChunk ? { fileName: cssChunk.fileName } : null,
  assets,
  additionalHeadTags,
  metadataScript,
  pageToHashMap
}
const stateFile = path.join(workRoot, 'state.json')
fs.writeFileSync(stateFile, JSON.stringify(state))
log(`state: ${(fs.statSync(stateFile).size / 1024).toFixed(0)} KB`)

// ── render page shards from the shared bundle ─────────────────────────────
const renderChildren = new Set()
function runRender(i) {
  return new Promise((resolve, reject) => {
    const args = [
      path.join(here, 'render-worker.mjs'),
      '--root', siteRoot,
      '--shard', String(i),
      '--total', String(workers),
      '--out', outDir,
      '--temp', tempDir,
      '--cache', cacheDir,
      '--state', stateFile,
      '--icons', path.join(workRoot, `icons-${i}.json`)
    ]
    if (limit > 0) args.push('--limit', String(limit))
    if (concurrency > 0) args.push('--concurrency', String(concurrency))
    if (htmlFp) {
      args.push(
        '--html-cache-dir', path.join(buildCacheDir, 'html'),
        '--html-fp', htmlFp
      )
      if (buildTime) args.push('--build-time', buildTime)
      if (htmlStatsFile) args.push('--html-stats', path.join(workRoot, `html-stats-${i}.json`))
    }
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' },
      stdio: 'inherit'
    })
    renderChildren.add(child)
    const settle = (err, code) => {
      renderChildren.delete(child)
      if (err) reject(err)
      else if (code === 0) resolve()
      else reject(new Error(`render worker ${i} exited ${code}`))
    }
    child.on('error', (err) => settle(err))
    child.on('exit', (code) => settle(null, code))
  })
}

function stopRenderWorkers() {
  for (const child of renderChildren) {
    try {
      child.kill()
    } catch {}
  }
}

  const tr = Date.now()
  try {
    await Promise.all(Array.from({ length: workers }, (_, i) => runRender(i)))
  } catch (err) {
    // A failed worker must not leave siblings writing into the dist after
    // the parent has already reported the build as failed.
    stopRenderWorkers()
    throw err
  }
  log(`render: ${((Date.now() - tr) / 1000).toFixed(2)}s`)
  if (htmlStatsFile && htmlFp) {
    try {
      const stats = collectHtmlStats(workRoot)
      if (stats.workers > 0) writeHtmlStats(htmlStatsFile, stats)
    } catch {}
  }

  // ── finalize: hashmap, icons, sitemap ───────────────────────────────────
  fs.writeFileSync(path.join(outDir, 'hashmap.json'), JSON.stringify(pageToHashMap))

  const usedIcons = new Set()
  for (let i = 0; i < workers; i++) {
    const f = path.join(workRoot, `icons-${i}.json`)
    if (!fs.existsSync(f)) continue
    for (const name of JSON.parse(fs.readFileSync(f, 'utf8'))) usedIcons.add(name)
  }
  if (internals.emitIconsCSS) {
    await internals.emitIconsCSS(cfg, usedIcons)
  } else if (internals.getIconsCSS) {
    const icons = require('@iconify-json/simple-icons/icons.json')
    const css = internals
      .getIconsCSS(icons, Array.from(usedIcons).sort(), {
        iconSelector: '.vpi-social-{name}',
        commonSelector: '.vpi-social',
        varName: 'icon',
        format: process.env.DEBUG ? 'expanded' : 'compressed',
        mode: 'mask'
      })
      .replace(/[^]*?}\n*/, '')
    fs.writeFileSync(path.join(outDir, 'vp-icons.css'), css)
  }
  if (internals.generateSitemap) {
    await internals.generateSitemap(cfg, pageMetaMap)
  }
  await cfg.buildEnd?.(cfg)

  if (cacheMaxHtmlGenerations > 0 && htmlFp && (!htmlStatsFile || fs.existsSync(htmlStatsFile))) {
    try {
      const pruned = pruneHtmlGenerations(buildCacheDir, {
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
} catch (err) {
  log('FAILED:', err?.stack || err)
  log('work dir kept at', workRoot)
  process.exitCode = 1
} finally {
  if (!keep && !process.exitCode) {
    try {
      fs.rmSync(workRoot, { recursive: true, force: true })
    } catch {}
  }
}
