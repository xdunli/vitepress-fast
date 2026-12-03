// One shard of a parallel VitePress build.
// Invoked by cli.mjs; not intended to be called directly.

import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { applyToSiteConfig } from './index.mjs'
import { createHtmlCacheBuild } from './lib/html-cache-build.mjs'
import { usesRolldown } from './lib/vp-compat.mjs'

const require = createRequire(path.join(process.cwd(), 'package.json'))
const vitepressModule = await import(pathToFileURL(require.resolve('vitepress')).href)
let build = vitepressModule.build

// VitePress 1.x bundles the client and server sequentially. Running them in
// parallel shortens the fixed part of every shard, but it also doubles the
// instantaneous CPU demand, which is a loss when several shards already
// saturate the machine. Opt-in via VITEPRESS_FAST_PARALLEL_SHARDS=1.
if (
  process.env.VITEPRESS_FAST_PARALLEL_SHARDS === '1' &&
  process.env.VITEPRESS_FAST_NO_PARALLEL !== '1' &&
  !usesRolldown()
) {
  try {
    const { createParallelBuild } = await import('./lib/parallel-build.mjs')
    build = (await createParallelBuild()).build
  } catch (err) {
    if (process.env.VITEPRESS_FAST_DEBUG) {
      console.warn('[vitepress-fast] parallel bundle unavailable:', err?.message || err)
    }
  }
}

const argv = process.argv.slice(2)
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const root = path.resolve(arg('root', path.join(process.cwd(), 'docs')))
const shard = Number(arg('shard', '0'))
const total = Number(arg('total', '1'))
const limit = Number(arg('limit', '0')) || 0
const shardRoot = path.resolve(arg('out', ''))
const searchIndexFile = arg('search-index', '')
const waitSearchIndex = argv.includes('--wait-search-index')
const captureSearchFile = arg('capture-search', '')
const pagesFile = arg('pages-file', '')
const htmlCacheDir = arg('html-cache-dir', '')
const htmlFp = arg('html-fp', '')
function makeHtmlCache(config, dir, fp) {
  const cacheRoot = path.join(dir, fp.slice(0, 16))
  fs.mkdirSync(cacheRoot, { recursive: true })
  const buildTime = (() => {
    try {
      return fs.readFileSync(path.join(process.cwd(), '.buildtime'), 'utf8').trim()
    } catch {
      return ''
    }
  })()
  const base = config.site?.base || '/'
  const sourceOf = (page) => config.rewrites?.inv?.[page] || page
  const keyOf = (src) =>
    createHash('sha256').update(src).update('\0').update(fp).digest('hex').slice(0, 16)
  const fileOf = (source, key) =>
    path.join(cacheRoot, `${source.replace(/[\\/]/g, '__')}.${key}.html`)
  const outOf = (page) => path.join(config.outDir, page.replace(/\.md$/, '.html'))
  const norm = (p) => String(p).replace(/\\/g, '/')
  return {
    apply(page, cfg, ctx) {
      const source = sourceOf(page)
      let src
      try {
        src = fs.readFileSync(path.join(cfg.srcDir, source), 'utf8')
      } catch {
        return false
      }
      const file = fileOf(source, keyOf(src))
      if (!fs.existsSync(file)) return false
      let html = fs.readFileSync(file, 'utf8')

      // 1. Head links measured against this build's chunk names.
      if (ctx.appChunk?.fileName) {
        // Keep any extra attributes (crossorigin, nonce, ...) but swap the
        // content-hashed app URL for this build's chunk; a stale URL breaks
        // the whole page after a cache hit.
        html = html.replace(
          /(<script\b[^>]*\bsrc=")[^"]*assets\/app\.[^"]*\.js("[^>]*><\/script>)/,
          `$1${base}${ctx.appChunk.fileName}$2`
        )
      }
      if (ctx.cssChunk?.fileName) {
        html = html.replace(
          /(<link rel="preload stylesheet" href=")[^"]*assets\/style\.[^"]*\.css("[^>]*>)/,
          `$1${base}${ctx.cssChunk.fileName}$2`
        )
      }
      const font = (ctx.additionalHeadTags || []).find(
        ([tag, attrs]) => tag === 'link' && attrs?.as === 'font'
      )?.[1]?.href
      if (font) {
        html = html.replace(
          /<link rel="preload" href="[^"]*inter-roman-latin[^"]*" as="font"[^>]*>/,
          `<link rel="preload" href="${font}" as="font" type="font/woff2" crossorigin>`
        )
      }

      // 2. Modulepreload list from the current app/page chunks.
      const srcAbs = path.resolve(cfg.srcDir, source)
      let real = srcAbs
      try {
        real = fs.realpathSync(srcAbs)
      } catch {}
      const output = ctx.result?.output || []
      const pageChunk = output.find(
        (c) =>
          c.type === 'chunk' &&
          c.facadeModuleId &&
          (norm(c.facadeModuleId) === norm(real) || norm(c.facadeModuleId) === norm(srcAbs))
      )
      const pageLean = pageChunk ? pageChunk.fileName.replace(/\.js$/, '.lean.js') : ''
      const imports = [
        ...(ctx.appChunk?.imports || []),
        ...(ctx.appChunk?.dynamicImports || []),
        ...(pageChunk?.imports || []),
        ...(pageChunk?.dynamicImports || [])
      ]
      const preload = [...new Set([...imports, pageLean].filter(Boolean))]
      html = html.replace(
        /<link rel="(?:modulepreload|prefetch)"[^>]*href="[^"]*assets\/[^"]*"[^>]*>/g,
        ''
      )
      if (preload.length) {
        const tags = preload
          .map((f) => `<link rel="modulepreload" href="${base}${f}">`)
          .join('\n    ')
        html = html.replace('</head>', `    ${tags}\n  </head>`)
      }

      // 3. Metadata chunk and the footer Build Time.
      if (ctx.metadataScript?.html) {
        html = html.replace(
          /<script[^>]*src="[^"]*metadata\.[a-f0-9]+\.js"[^>]*><\/script>/,
          ctx.metadataScript.html
        )
      }
      if (buildTime) html = html.replace(/Build Time [^<]*/g, `Build Time ${buildTime}`)

      const out = outOf(page)
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, html)
      return true
    },
    save(page, cfg) {
      try {
        const source = sourceOf(page)
        const src = fs.readFileSync(path.join(cfg.srcDir, source), 'utf8')
        const html = fs.readFileSync(outOf(page), 'utf8')
        fs.writeFileSync(fileOf(source, keyOf(src)), html)
      } catch {}
    }
  }
}

if (htmlCacheDir && htmlFp && !usesRolldown()) {
  try {
    build = (await createHtmlCacheBuild()).build
  } catch (err) {
    if (process.env.VITEPRESS_FAST_DEBUG) {
      console.warn('[vitepress-fast] HTML cache patch unavailable:', err?.message || err)
    }
  }
}

const noHighlight = argv.includes('--no-highlight')
const hljs = argv.includes('--hljs')
const saveShikiCache = argv.includes('--save-shiki-cache')
const cacheTransforms = argv.includes('--cache-transforms')
  ? true
  : argv.includes('--no-cache-transforms')
    ? false
    : undefined
const profile = argv.includes('--profile')
const treeshake = argv.includes('--no-treeshake') ? false : undefined
const concurrency = Number(arg('concurrency', '0')) || 0
const fast = argv.includes('--fast')

fs.mkdirSync(shardRoot, { recursive: true })
const outDir = path.join(shardRoot, 'dist')
const tempDir = path.join(shardRoot, 'temp')
const cacheDir = path.join(shardRoot, 'cache')
for (const dir of [outDir, tempDir, cacheDir]) fs.mkdirSync(dir, { recursive: true })

const started = Date.now()
let capturedSearch = null
// Per-page build cost (ms) captured by the transformHtml wrapper below;
// written to disk after the build so the next build can balance shards.
const pageCosts = new Map()
// Completion time (ms) of the previous transformHtml call: transformHtml is
// called once per rendered page in render order, so the gap between two
// consecutive calls is that page's render + assembly cost.
let lastHtmlDone = null
await build(root, {
  onAfterConfigResolve(cfg) {
    if (captureSearchFile) {
      cfg.__vpFastSearchCapture = new Map()
      capturedSearch = cfg.__vpFastSearchCapture
    }
    if (htmlCacheDir && htmlFp) {
      cfg.__vpFastHtmlCache = makeHtmlCache(cfg, htmlCacheDir, htmlFp)
    }
    if (searchIndexFile) {
      if (waitSearchIndex) cfg.__vpFastSearchIndexFile = searchIndexFile
      else cfg.__vpFastSearchIndex = JSON.parse(fs.readFileSync(searchIndexFile, 'utf8'))
    }
    // Contiguous, deterministic shards keep link checking predictable.
    if (pagesFile) {
      cfg.pages = JSON.parse(fs.readFileSync(pagesFile, 'utf8'))
    } else {
      if (limit > 0) cfg.pages = cfg.pages.slice(0, limit)
      cfg.pages = cfg.pages.filter((_, i) => i % total === shard)
    }
    // A subset always produces false dead links; validation is done by a
    // single full build or skipped here, and the HTML output is unaffected.
    cfg.ignoreDeadLinks = true
    cfg.outDir = outDir
    cfg.tempDir = tempDir
    cfg.cacheDir = cacheDir
    cfg.vite ||= {}
    cfg.vite.ssr ||= {}
    cfg.vite.ssr.noExternal = [
      ...(cfg.vite.ssr.noExternal || []),
      '@xterm/xterm',
      '@xterm/addon-fit'
    ]
    // Default is VitePress' own Shiki output, untouched. `--hljs` swaps in
    // highlight.js for speed; `--no-highlight` escapes the code as plain text.
    applyToSiteConfig(cfg, {
      highlight: noHighlight ? 'none' : hljs ? 'hljs' : 'shiki',
      saveShikiCache,
      cacheFile: path.join(shardRoot, 'transform-cache.json.gz'),
      // Only write this worker's new entries; the parent unions the deltas
      // onto the shared base cache (avoids N full-cache rewrites).
      cacheDelta: true,
      hardlinkPublic: false,
      ...(cacheTransforms === undefined ? {} : { cacheTransforms }),
      ...(captureSearchFile ? { captureSearch: true, captureFile: captureSearchFile } : {}),
      ...(treeshake === undefined ? {} : { treeshake }),
      ...(concurrency > 0 ? { concurrency } : {}),
      fast,
      profile
    })
    // Map this shard's pages to their output HTML names so every page gets
    // a measured cost, whichever form the render context arrives in.
    const pageByHtml = new Map()
    const knownPages = new Set()
    // VitePress resolves rewrites into cfg.rewrites.map (source -> output) and
    // cfg.rewrites.inv (output -> source). Use those resolved mappings directly
    // instead of re-parsing the raw :param patterns.
    const rewrittenHtml = (page) => {
      const out = cfg.rewrites?.map?.[page] || page
      return String(out).replace(/\.md$/, '.html')
    }
    for (const p of cfg.pages) {
      const norm = String(p).replace(/\\/g, '/')
      knownPages.add(norm)
      pageByHtml.set(rewrittenHtml(norm), norm)
    }
    // transformHtml is called once per rendered page, in render order, so the
    // gap between two consecutive calls is that page's cost. (Pairing it with
    // transformPageData does not work: the data transforms all run in an
    // earlier phase, so that gap measures the phase boundary, not the page.)
    const origTransformHtml = typeof cfg.transformHtml === 'function'
      ? cfg.transformHtml
      : (html) => html
    cfg.transformHtml = function (html, htmlFileName, ctx, ...rest) {
      const t = process.hrtime.bigint()
      const result = origTransformHtml.call(this, html, htmlFileName, ctx, ...rest)
      const done = () => {
          const now = Number(process.hrtime.bigint()) / 1e6
          // Prefer the page id from the render context; fall back to the
          // output path (<outDir>/<page>.html) when it is absent.
          // VitePress render context may report a path relative to a
          // different base (e.g. missing a nested directory prefix), so only
          // trust it when it matches a page we were actually assigned.
          let page = typeof ctx?.page === 'string' ? ctx.page : ''
          if (!page || !knownPages.has(page)) {
            const rel = String(htmlFileName).replace(/\\/g, '/')
            page = pageByHtml.get(rel) || ''
            if (!page) {
              // htmlFileName is <outDir>/<page>.html; match by suffix when the
              // outDir prefix does not line up exactly.
              for (const [htmlName, p] of pageByHtml) {
                if (rel.endsWith('/' + htmlName) || rel === htmlName) { page = p; break }
              }
            }
            // Last resort: use inverse rewrites directly. Extract the
            // relative .md path from the absolute HTML file name.
            if (!page) {
              const idx = rel.lastIndexOf('/dist/')
              const md = (idx >= 0 ? rel.slice(idx + 6) : rel).replace(/\.html$/, '.md')
              page = cfg.rewrites?.inv?.[md] || md
            }
          }
          // First page of the shard: no previous arrival to diff against,
          // so use its own assembly time as a lower bound.
          pageCosts.set(page, lastHtmlDone === null ? now - Number(t) / 1e6 : now - lastHtmlDone)
          lastHtmlDone = now
        }
        if (result && typeof result.then === 'function') result.then(done, () => {})
        else done()
      return result
    }
    console.log(
      `[vp-fast worker ${shard + 1}/${total}] ${cfg.pages.length} pages -> ${outDir}`
    )
  }
})
if (captureSearchFile && capturedSearch && !fs.existsSync(captureSearchFile)) {
  const tmp = `${captureSearchFile}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(captureSearchFile), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(capturedSearch)))
  fs.renameSync(tmp, captureSearchFile)
}
// Hand the parent this shard's per-page timings so the next build can
// balance shards by measured cost. Written even when small: the merge is a
// plain JSON union, and a missing file just means "no data yet".
if (pageCosts.size) {
  try {
    const file = path.join(shardRoot, 'page-costs.json')
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(pageCosts)))
    fs.renameSync(tmp, file)
  } catch {}
}
const cpu = process.cpuUsage()
console.log(
  `[vp-fast worker ${shard + 1}/${total}] done in ${((Date.now() - started) / 1000).toFixed(2)}s` +
    (process.env.VITEPRESS_FAST_DEBUG
      ? ` cpu=${((cpu.user + cpu.system) / 1e6).toFixed(1)}s`
      : '')
)
