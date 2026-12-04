import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { makeManualChunks } from './lib/manual-chunks.mjs'
import { getGitTimestampMap } from './lib/git-timestamps.mjs'
import {
  hashKey,
  loadTransformCache,
  saveTransformCache,
  stripClientScript
} from './lib/transform-cache.mjs'
import { usesRolldown, wrapHook, isThenable } from './lib/vp-compat.mjs'
import { pluginTag } from './lib/version.mjs'
import { cacheReadPath, cacheWritePath } from './lib/cache-dir.mjs'

const defaults = {
  fastChunks: true,
  noCompressedSize: true,
  cssMinify: true,
  // Rollup's tree-shaking dominates the fixed app-shell bundle on large
  // themes. Disabling it trades bundle size for build speed.
  treeshake: true,
  fastGit: true,
  shikiCache: true,
  saveShikiCache: false,
  // VitePress ships Shiki. Leave it alone unless asked otherwise:
  //   'shiki' — VitePress/Shiki output, byte-for-byte the original
  //   'hljs'  — highlight.js (much faster on large sites, different theme,
  //             no line-level [!code] effects)
  //   'none'  — escaped plain text (fastest, no colours)
  highlight: 'shiki',
  fastStatic: false,
  hardlinkPublic: true,
  stableChunks: false,
  ssrNoExternal: ['@xterm/xterm', '@xterm/addon-fit'],
  cacheTransforms: true,
  cacheMaxEntries: 50000,
  rollupCache: false,
  cacheFile: '',
  // Shard workers write only their new entries; the parent unions the deltas
  // onto the shared base cache. Single-process builds keep the default and
  // save the full cache.
  cacheDelta: false,
  concurrency: 0,
  profile: false
}

const HIGHLIGHT_MODES = ['shiki', 'hljs', 'none']

function normalizeOptions(raw = {}) {
  const opts = { ...defaults, ...raw }
  // `fast: false` is the programmatic equivalent of the CLI's `--no-fast`:
  // keep the plugin registered (search capture still needs it) but turn off
  // every build-time shortcut. An explicit highlight mode and an explicit
  // treeshake choice are output decisions, so they survive the master switch.
  if (raw.fast === false) {
    Object.assign(opts, {
      fast: false,
      fastChunks: false,
      noCompressedSize: false,
      cssMinify: false,
      fastGit: false,
      shikiCache: false,
      saveShikiCache: false,
      fastStatic: false,
      hardlinkPublic: false,
      stableChunks: false,
      cacheTransforms: false,
      rollupCache: false
    })
    if (raw.highlight === undefined) opts.highlight = 'shiki'
    if (raw.treeshake === undefined) opts.treeshake = true
  }
  // Backwards compatibility: `fastHighlight: true` meant highlight.js.
  if (raw.fastHighlight === true && raw.highlight === undefined) opts.highlight = 'hljs'
  if (!HIGHLIGHT_MODES.includes(opts.highlight)) opts.highlight = 'shiki'
  if (raw.cacheMaxEntries === undefined) {
    const envMax = Number(process.env.VITEPRESS_FAST_CACHE_MAX_ENTRIES)
    if (Number.isFinite(envMax) && envMax > 0) opts.cacheMaxEntries = Math.floor(envMax)
  }
  // Kept as a derived flag so existing call sites keep working.
  opts.fastHighlight = opts.highlight === 'hljs'
  return opts
}

const require = createRequire(import.meta.url)
const wrappedPlugins = new WeakSet()
const ssrPlugins = new WeakMap()

function packageVersion(name, from = import.meta.url) {
  const req = createRequire(from)
  try {
    return req(`${name}/package.json`).version
  } catch {}
  try {
    // `exports` may block `/package.json`; walk up from the entry module.
    let dir = path.dirname(req.resolve(name))
    for (let i = 0; i < 8; i++) {
      const file = path.join(dir, 'package.json')
      if (fs.existsSync(file)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
          if (pkg.name === name) return pkg.version || ''
        } catch {}
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {}
  return ''
}

function siteRequireBase(siteConfig) {
  return path.join(siteConfig?.root || siteConfig?.srcDir || process.cwd(), 'package.json')
}

function configFingerprint(siteConfig, highlightMode = 'shiki') {
  const from = siteRequireBase(siteConfig)
  const parts = [
    pluginTag(),
    process.versions.node,
    packageVersion('vitepress', from),
    packageVersion('vue', from),
    packageVersion('@vue/compiler-sfc', from),
    // The cached markdown SFC already contains highlighted code, so the
    // highlighter choice is part of the cache identity.
    `highlight:${highlightMode}`
  ]
  const repoRoot = siteConfig?.srcDir ? findGitRoot(siteConfig.srcDir) : null
  if (repoRoot) {
    try {
      parts.push(
        execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim()
      )
    } catch {}
  }
  try {
    if (siteConfig?.configPath) parts.push(fs.statSync(siteConfig.configPath).mtimeMs)
  } catch {}
  try {
    const { config, highlight, ...serializable } = siteConfig?.markdown || {}
    parts.push(JSON.stringify(serializable))

  } catch {}
  return hashKey(...parts)
}

const patchedConfigs = new WeakSet()
const patchedShiki = new WeakSet()
const patchedHighlight = new WeakSet()
const patchedPlain = new WeakSet()
const patchedSearch = new WeakSet()

function findGitRoot(start) {
  let dir = path.resolve(start)
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function patchGitTimestamps(siteConfig) {
  if (!siteConfig || patchedConfigs.has(siteConfig)) return
  patchedConfigs.add(siteConfig)
  if (!siteConfig.lastUpdated) return
  const srcDir = siteConfig.srcDir
  const repoRoot = findGitRoot(srcDir)
  if (!repoRoot) return
  siteConfig.lastUpdated = false
  const original = siteConfig.transformPageData
  siteConfig.transformPageData = async function (pageData, ctx) {
    const additional = original ? await original(pageData, ctx) : undefined
    const data = additional ? { ...pageData, ...additional } : pageData
    if (data.frontmatter?.lastUpdated === false) return additional
    let lastUpdated
    if (data.frontmatter?.lastUpdated instanceof Date) {
      lastUpdated = +data.frontmatter.lastUpdated
    } else {
      const abs = path.join(srcDir, data.filePath || '')
      const rel = path.relative(repoRoot, abs).replace(/\\/g, '/')
      const seconds = getGitTimestampMap(repoRoot).get(rel)
      lastUpdated = seconds === undefined ? Number.NaN : seconds * 1000
    }
    return { ...(additional || {}), lastUpdated }
  }
}

export async function linkPublicDir(src, dest) {
  if (!fs.existsSync(src)) return { linked: 0, copied: 0 }
  const srcAbs = path.resolve(src)
  const destAbs = path.resolve(dest)
  const inside = (parent, child) => {
    const rel = path.relative(parent, child)
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
  }
  // `--out-dir docs/public` used to walk the public tree, delete each source
  // and then fail to link it. Refuse overlapping trees instead of losing data.
  if (inside(srcAbs, destAbs) || inside(destAbs, srcAbs)) {
    throw new Error(`refusing to link public files into an overlapping output: ${dest}`)
  }
  let linked = 0
  let copied = 0
  // Walk synchronously (readdir is cheap), then link in parallel: on a
  // large public dir the per-file linkSync plus a recursive mkdirSync
  // per file dominates. Directory creation is deduplicated to one call
  // per directory; fs.promises.link is bounded by the libuv thread pool.
  const files = []
  const dirs = new Set()
  fs.mkdirSync(dest, { recursive: true })
  const walk = (dir, rel = '') => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const from = path.join(dir, e.name)
      const to = path.join(dest, rel, e.name)
      if (e.isDirectory()) {
        dirs.add(to)
        walk(from, path.join(rel, e.name))
      } else {
        files.push({ from, to })
      }
    }
  }
  walk(src)
  for (const d of dirs) {
    try {
      // `mkdir -p` through an existing symlink would create every public file
      // in an unrelated directory. Replace a symlinked directory first; a
      // normal directory is left alone.
      if (fs.lstatSync(d).isSymbolicLink()) fs.rmSync(d, { recursive: true, force: true })
    } catch {}
    try {
      fs.mkdirSync(d, { recursive: true })
    } catch {
      // A previous build can leave a file (or a symlink) where this build has
      // a directory. Replace that entry rather than aborting the whole build.
      fs.rmSync(d, { force: true })
      fs.mkdirSync(d, { recursive: true })
    }
  }
  await Promise.all(
    files.map(async ({ from, to }) => {
      const replace = () => fs.promises.rm(to, { recursive: true, force: true })
      try {
        // Async rm keeps the 1290 removals off the main thread too; each
        // target path is distinct, so the parallel tasks never race. The
        // recursive flag matters when a previous build left a directory where
        // the public tree now has a file (or a symlink points at a directory).
        await replace()
        await fs.promises.link(from, to)
        linked++
      } catch {
        try {
          await replace()
          await fs.promises.cp(from, to, { recursive: true, force: true })
          copied++
        } catch (err) {
          throw new Error(`failed to copy public entry ${from}: ${err.message}`)
        }
      }
    })
  )
  return { linked, copied }
}

const HLJS_ALIASES = {
  txt: 'plaintext',
  text: 'plaintext',
  plaintext: 'plaintext',
  shell: 'bash',
  shellscript: 'bash',
  sh: 'bash',
  'c++': 'cpp',
  json: 'json',
  yml: 'yaml',
  make: 'makefile',
  ps1: 'powershell',
  dos: 'bat',
  objective: 'objectivec',
  'objective-c': 'objectivec',
  vue: 'html',
  'vue-html': 'html'
}

function buildHljsCss(req) {
  const cssRoot = path.dirname(req.resolve('highlight.js/package.json'))
  const read = (f) => fs.readFileSync(path.join(cssRoot, 'styles', f), 'utf8')
  const add = (css, scope) => {
    const out = []
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const block of clean.split('}')) {
      const i = block.indexOf('{')
      if (i < 0) continue
      let selector = block.slice(0, i).trim()
      let body = block.slice(i + 1).trim()
      if (!selector) continue
      if (/^(pre code|code)\.hljs$/.test(selector)) continue
      body = body.replace(/background:\s*[^;]+;?/g, '')
      if (selector === '.hljs') body = `color:${scope === 'dark' ? '#c9d1d9' : '#24292e'};${body}`
      const sels = selector
        .split(',')
        .map((s) => `${scope === 'dark' ? 'html.dark' : 'html:not(.dark)'} ${s.trim()}`)
        .join(', ')
      out.push(`${sels}{${body}}`)
    }
    return out.join('\n')
  }
  return `${add(read('github.css'), 'light')}\n${add(read('github-dark.css'), 'dark')}`
}

function patchFastHighlight(siteConfig) {
  if (!siteConfig?.markdown || siteConfig.__vpFastDisableHighlight) return
  if (patchedHighlight.has(siteConfig.markdown)) return
  patchedHighlight.add(siteConfig.markdown)
  if (process.env.VITEPRESS_FAST_DEBUG) console.log('[vitepress-fast] patchFastHighlight ON')
  const req = createRequire(path.join(siteConfig.root || siteConfig.srcDir, 'package.json'))
  let hljs
  try {
    hljs = req('highlight.js/lib/common')
  } catch {
    throw new Error(
      'vitepress-fast: `--hljs` needs highlight.js in the project. ' +
        'Install it with `npm i -D highlight.js`, or drop `--hljs` to keep VitePress\' own Shiki output.'
    )
  }
  siteConfig.markdown.highlight = (str, lang) => {
    // VitePress code annotations (`// [!code focus]`, `[!code ++]`, ...) are
    // normally consumed by its Shiki transformers. With a custom highlighter
    // we replicate the text part: a comment that is only a marker is removed
    // entirely (whole line when standalone), otherwise just the marker token.
    const onlyMarker = /^[ \t]*(?:\/\/|#|--|<!--)[ \t]*\[!code[^\]]*\][ \t]*(?:-->)?[ \t]*$/
    const trailingMarker =
      /[ \t]*(?:\/\/|#|--|<!--)[ \t]*\[!code[^\]]*\][ \t]*(?:-->)?[ \t]*$/
    const marker = /[ \t]*\[!code\s+[^\]]*\]/g
    const code = String(str)
      .split('\n')
      .filter((line) => !onlyMarker.test(line))
      .map((line) => line.replace(trailingMarker, '').replace(marker, ''))
      .join('\n')
      // VitePress trims trailing whitespace of the whole block before
      // highlighting (`str.trimEnd()`), so mirror that exactly.
      .trimEnd()
    // markdown-it falls back to the raw token content when the highlighter
    // returns an empty string, which re-introduces the whitespace of an empty
    // fence. Keep an empty line marker so empty blocks stay empty.
    if (!code) return '<span class="line"><span></span></span>'
    const name = HLJS_ALIASES[String(lang || '').toLowerCase()] || String(lang || '').toLowerCase()
    try {
      if (name && hljs.getLanguage(name)) {
        return hljs.highlight(code, { language: name, ignoreIllegals: true }).value
      }
    } catch {}
    return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  const origConfig = siteConfig.markdown.config
  siteConfig.markdown.config = (md) => {
    if (origConfig) origConfig(md)
    const fence = md.renderer.rules.fence
    if (fence) {
      md.renderer.rules.fence = (...args) => {
        const out = fence(...args)
        return out.replace('<pre>', '<pre v-pre class="vp-fast-code">')
      }
    }
  }
  const css = buildHljsCss(req)
  const base = siteConfig.site?.base || '/'
  if (siteConfig.site) {
    siteConfig.site.head ||= []
    siteConfig.site.head.push(['link', { rel: 'stylesheet', href: `${base}vitepress-fast-hljs.css` }])
  }
  siteConfig.__vpFastHljsCss = css
}

// `--no-highlight`: keep the Markdown structure but do not colour code. The
// escaped text is what VitePress would have fed to a highlighter anyway; the
// `v-pre` marker stops Vue from trying to compile `{{ }}` inside snippets.
function patchPlainHighlight(siteConfig) {
  if (!siteConfig?.markdown || siteConfig.__vpFastDisableHighlight) return
  if (patchedPlain.has(siteConfig.markdown)) return
  patchedPlain.add(siteConfig.markdown)
  siteConfig.__vpFastDisableHighlight = true
  siteConfig.markdown.highlight = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trimEnd()
  const origConfig = siteConfig.markdown.config
  siteConfig.markdown.config = (md) => {
    if (origConfig) origConfig(md)
    const fence = md.renderer.rules.fence
    if (fence) {
      md.renderer.rules.fence = (...args) => fence(...args).replace('<pre>', '<pre v-pre>')
    }
  }
}

function toFastStaticModule(vueSrc) {
  if (/<style\b|<custom\b/i.test(vueSrc)) return null
  if (/\{\{/.test(vueSrc)) return null
  if (/<(?:ClientOnly|Suspense|Mermaid|StepList|ProducCompareView|AiThinkerPCBAService)\b/.test(vueSrc)) return null
  const scriptRe = /<script[^>]*>([\s\S]*?)<\/script>/g
  const scripts = [...vueSrc.matchAll(scriptRe)]
  if (scripts.length !== 1) return null
  const scriptTag = scripts[0][0]
  if (/\bsetup\b|\blang=/.test(scriptTag)) return null
  const script = scripts[0][1]
  const tpl = /<template><div>([\s\S]*)<\/div><\/template>/.exec(vueSrc)
  if (!tpl) return null
  const html = tpl[1]
  if (/<script\b/i.test(html) || /<([A-Z][A-Za-z0-9-]*)\b/.test(html)) return null
  if (/\sv-(?:if|for|show|model|bind|on|html|text)\b|[:@][A-Za-z-]+\s*=/.test(html)) return null
  const defaultRe = /export\s+default\s*\{\s*name\s*:\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_$.]+)\s*\}/
  if (!defaultRe.test(script)) return null
  const replaced = script.replace(
    defaultRe,
    `export default {name: __vpFastName, render() { return h("div", { innerHTML: __vpFastHtml }) }}`
  )
  if (replaced === script) return null
  return `import { h } from "vue"\nconst __vpFastHtml = ${JSON.stringify(html)}\nconst __vpFastName = "vitepress-fast-static"\n${replaced}\n`
}

async function readSearchIndexFile(file) {
  const deadline = Date.now() + 180000
  for (;;) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length) return parsed
    } catch {}
    if (Date.now() > deadline) {
      throw new Error(`vitepress-fast: search index not ready: ${file}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}

function patchLocalSearchPrecomputed(plugin, siteConfig) {
  const initial = siteConfig.__vpFastSearchIndex
  const file = siteConfig.__vpFastSearchIndexFile
  if (!plugin || patchedSearch.has(plugin) || (!initial && !file)) return
  patchedSearch.add(plugin)
  // The index may still be building in another process; the first `load` of
  // the virtual module waits for it instead of blocking the whole build.
  const mapPromise = initial ? Promise.resolve(initial) : readSearchIndexFile(file)
  mapPromise.catch(() => {})
  const prefix = '/@localSearchIndex'
  wrapHook(plugin, 'load', (original) => async function (id, ...rest) {
    // VitePress 2 may append `?v=<n>` to the virtual id in dev.
    const s = String(id).replace(/\?.*$/, '')
    if (s === prefix || s.startsWith(prefix)) {
      const map = await mapPromise
      if (s === prefix) {
        const records = Object.keys(map)
          .map((k) => `${JSON.stringify(k)}: () => import('@localSearchIndex${k}')`)
          .join(',')
        return `export default {${records}}`
      }
      const key = s.slice(prefix.length)
      return `export default ${JSON.stringify(map[key] ?? '{}')}`
    }
    return original.call(this, id, ...rest)
  })
}

function shikiCacheSalt(siteConfig) {
  const theme = siteConfig?.markdown?.theme
  const from = siteRequireBase(siteConfig)
  return [
    // Bumped when the salt/key scheme changes; old entries simply miss.
    'vitepress-fast-shiki-cache-v3',
    `vitepress@${packageVersion('vitepress', from)}`,
    `shiki@${packageVersion('shiki', from)}`,
    typeof theme === 'string' ? theme : JSON.stringify(theme || '')
  ].join('|')
}

function readShikiCacheFile(file, salt) {
  try {
    if (!fs.existsSync(file)) return null
    const zlib = require('node:zlib')
    const raw = fs.readFileSync(file)
    const json = JSON.parse(
      raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8')
    )
    if (json?.salt !== salt || typeof json.entries !== 'object') return null
    return json.entries
  } catch {
    return null
  }
}

function writeShikiCacheFile(file, salt, entries) {
  const zlib = require('node:zlib')
  const payload = JSON.stringify({ salt, entries })
  const out = zlib.gzipSync(Buffer.from(payload), { level: 9 })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, out)
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
    throw err
  }
}

// Cache Shiki's rendered HTML per code block.
//
// The cache sits on the highlighter itself (`shikiSetup` -> `codeToHtml`),
// not on `markdown.highlight`: VitePress 2 wraps the markdown highlighter in
// MarkdownItAsync, which replaces async results with placeholders that must
// never be replayed. Caching one level lower avoids that entirely and works
// for both the sync (1.x) and async (2.x) Shiki APIs.
//
// Two layers: an in-memory map and an optional gzipped file shared between
// runs, keyed by `(code, lang, meta, salt)`. The salt covers VitePress/Shiki
// versions and the configured theme, so upgrading either invalidates the file
// instead of serving stale markup.
function patchShikiCache(siteConfig, options = {}) {
  if (!siteConfig?.markdown || patchedShiki.has(siteConfig.markdown)) return
  patchedShiki.add(siteConfig.markdown)
  const salt = shikiCacheSalt(siteConfig)
  const readFile = options.cacheFile || cacheReadPath(process.cwd(), 'shiki-cache.json.gz')
  const writeFile = options.cacheFile || cacheWritePath(process.cwd(), 'shiki-cache.json.gz')
  const outFile = process.env.VITEPRESS_FAST_SHIKI_CACHE_OUT || ''
  let entries = null
  let dirty = false
  let hits = 0
  let misses = 0
  const store = () => {
    if (entries === null) entries = readShikiCacheFile(readFile, salt) || {}
    return entries
  }

  const originalSetup = siteConfig.markdown.shikiSetup
  siteConfig.markdown.shikiSetup = async function (highlighter) {
    if (originalSetup) await originalSetup(highlighter)
    if (highlighter.__vpFastShikiCache) return
    highlighter.__vpFastShikiCache = true
    const original = highlighter.codeToHtml.bind(highlighter)
    highlighter.codeToHtml = function (code, opts = {}) {
      const meta = opts.meta?.__raw || opts.meta || ''
      const key = hashKey(
        `${code}\u0000${opts.lang || ''}\u0000${meta}\u0000${
          typeof opts.theme === 'string' ? opts.theme : JSON.stringify(opts.themes || '')
        }\u0000${salt}`
      )
      const cache = store()
      const hit = cache[key]
      if (hit !== undefined) {
        hits++
        return hit
      }
      misses++
      const out = original(code, opts)
      if (isThenable(out)) {
        return out.then((value) => {
          if (typeof value === 'string') {
            cache[key] = value
            dirty = true
          }
          return value
        })
      }
      if (typeof out === 'string') {
        cache[key] = out
        dirty = true
      }
      return out
    }
  }

  const save = options.save || process.env.VITEPRESS_FAST_SHIKI_CACHE_SAVE === '1'
  const flush = () => {
    if (process.env.VITEPRESS_FAST_DEBUG) {
      console.log(`[vitepress-fast] shiki cache: ${hits} hits, ${misses} misses`)
    }
    if (!save || !dirty) return
    try {
      writeShikiCacheFile(outFile || writeFile, salt, store())
      dirty = false
    } catch {}
  }
  process.once('exit', flush)
  if (save) {
    process.once('SIGINT', () => {
      flush()
      process.exit(130)
    })
  }
}

/**
 * Vite plugin. Add it to `vite.plugins` in docs/.vitepress/config.mts:
 *
 *   import { vitepressFast } from 'vitepress-fast'
 *   vite: { plugins: [vitepressFast(), ...] }
 *
 * It only changes build-time behavior; docs sources and rendered output stay
 * the same (apart from chunk file names, which are still content-hashed).
 */
export function vitepressFast(options = {}) {
  const opts = normalizeOptions(options)
  const timings = new Map()
  const state = {
    cache: null,
    fingerprint: '',
    file: opts.cacheFile || cacheWritePath(process.cwd(), 'transform-cache.json.gz'),
    dirty: false,
    closes: 0,
    saved: false,
    rollupCache: null,
    siteConfig: null,
    resolved: null,
    clientResolved: null,
    publicDone: false,
    fastIds: new Set(),
    fastStaticCount: 0,
    dirtyKeys: new Set()
  }

  const debugCache = !!opts.debug || !!process.env.VITEPRESS_FAST_DEBUG

  function ensureCache(siteConfig) {
    if (state.cache) return
    // The shard CLI supplies a per-worker cache file after the plugin was
    // created, so the runtime option (not the captured one) wins.
    if (opts.cacheFile) state.file = opts.cacheFile
    state.fingerprint = configFingerprint(siteConfig, opts.highlight)
    // Read the legacy package cache once after an upgrade; new entries are
    // always written to the configured (out-of-package) location.
    const readFile = opts.cacheFile || cacheReadPath(process.cwd(), 'transform-cache.json.gz')
    state.cache = loadTransformCache(readFile, state.fingerprint)
    if (opts.profile || debugCache) {
      console.log(
        `[vitepress-fast] transform cache ${state.cache.loaded ? 'loaded' : 'empty'} (${state.cache.entries.size} entries) fp=${state.fingerprint.slice(0, 10)} ${state.file}`
      )
    }
  }

  function saveCache() {
    if (state.saved || !state.dirty || !state.cache) return
    state.saved = true
    const t = performance.now()
    // In shard mode each worker seeds from the shared base cache, so only
    // entries it actually produced need to be written back. The parent
    // re-unions them onto the base. Writing the full map N times made the
    // merge phase O(N * cache size) in both I/O and parse time.
    const toSave = opts.cacheDelta
      ? new Map(
          [...state.dirtyKeys].map((k) => [k, state.cache.entries.get(k)]).filter(([, v]) => v !== undefined)
        )
      : state.cache.entries
    const result = saveTransformCache(state.file, state.fingerprint, toSave, opts.cacheMaxEntries)
    if (result && opts.cacheDelta) {
      // Marker for the parent: only dirty parts need to be merged.
      try {
        fs.writeFileSync(`${state.file}.dirty`, '1')
      } catch {}
    }
    if (opts.profile || debugCache) {
      console.log(
        `[vitepress-fast] transform cache saved: ${result ? `${(result.bytes / 1024 / 1024).toFixed(1)} MB, ${result.entries} entries` : 'failed'} (${((performance.now() - t) / 1000).toFixed(2)}s)`
      )
    }
  }

  function captureSearchHtml(id, sfc) {
    const siteConfig = state.siteConfig
    const store = siteConfig?.__vpFastSearchCapture
    if (!store || typeof sfc !== 'string') return
    const m = /<template><div>([\s\S]*)<\/div><\/template>/.exec(sfc)
    if (!m) return
    const file = String(id).split('?')[0]
    const rel = path.relative(siteConfig.srcDir || '', file).replace(/\\/g, '/')
    if (!store.has(rel)) store.set(rel, m[1])
  }

  function wrapTransform(plugin, kind) {
    if (!plugin || wrappedPlugins.has(plugin)) return
    const hook = plugin.transform
    const original = typeof hook === 'function' ? hook : hook && hook.handler
    if (typeof original !== 'function') return
    wrappedPlugins.add(plugin)

    const wrapped = async function (code, id, ...rest) {
      const ssr = !!ssrPlugins.get(plugin)
      const useCache = !!state.cache
      if (kind === 'vitepress') {
        if (!id.endsWith('.md')) {
          return original.call(this, code, id, ...rest)
        }
        if (code.includes('@include:')) {
          // The snippet plugin expands includes inside the transform; capture
          // the resulting SFC so the search index still sees this page.
          const result = await original.call(this, code, id, ...rest)
          const sfc = typeof result === 'string' ? result : result?.code
          if (typeof sfc === 'string') captureSearchHtml(id, sfc)
          return result
        }
        const key = useCache ? hashKey('md', id, code, state.fingerprint) : null
        const entry = useCache ? state.cache.entries.get(key) : null
        if (entry && typeof entry.md === 'string') {
          captureSearchHtml(id, entry.md)
          const sfc = ssr ? stripClientScript(entry.md) : entry.md
          if (opts.fastStatic) {
            const fast = toFastStaticModule(sfc)
            if (fast) {
              state.fastIds.add(id)
              state.fastStaticCount++
              return fast
            }
          }
          return sfc
        }
        const result = await original.call(this, code, id, ...rest)
        let sfc = typeof result === 'string' ? result : result?.code
        if (typeof sfc === 'string') {
          captureSearchHtml(id, sfc)
          if (useCache) {
            state.cache.entries.set(key, { ...(entry || {}), md: sfc })
            state.dirtyKeys.add(key)
            state.dirty = true
          }
          if (opts.fastStatic) {
            const fast = toFastStaticModule(sfc)
            if (fast) {
              state.fastIds.add(id)
              state.fastStaticCount++
              return fast
            }
          }
        }
        return result
      }

      // @vitejs/plugin-vue: cache the compiled SFC for both client and SSR.
      if (!useCache) return original.call(this, code, id, ...rest)
      if (state.fastIds.has(id)) return null
      if (!id.endsWith('.md') && !id.endsWith('.vue')) {
        return original.call(this, code, id, ...rest)
      }
      // plugin-vue serves <style>/custom blocks through extra sub-requests and
      // relies on its descriptor cache being populated by this transform. A
      // cache hit would bypass that, so leave those files on the normal path.
      if (/<style\b|<custom\b/i.test(code)) {
        return original.call(this, code, id, ...rest)
      }
      const key = hashKey('vue', ssr ? 'ssr' : 'client', id, code, state.fingerprint)
      const entry = state.cache.entries.get(key)
      if (entry && typeof entry.code === 'string') {
        return { code: entry.code, map: null }
      }
      const result = await original.call(this, code, id, ...rest)
      if (typeof result === 'string') {
        state.cache.entries.set(key, { ...(entry || {}), code: result })
        state.dirtyKeys.add(key)
        state.dirty = true
      } else if (result && typeof result.code === 'string') {
        state.cache.entries.set(key, { ...(entry || {}), code: result.code })
        state.dirtyKeys.add(key)
        state.dirty = true
      }
      return result
    }

    if (typeof hook === 'function') plugin.transform = wrapped
    else plugin.transform = { ...hook, handler: wrapped }
  }

  const plugin = {
    name: 'vitepress-fast',
    enforce: 'pre',
    // Remember the options so the shard CLI can re-apply early hooks
    // (markdown highlighting) before VitePress creates its renderer.
    __vpFastOptions: opts,

    config(config, env) {
      if (env.command !== 'build') return
      // Vite runs the config hook once for the client bundle and once for the
      // SSR bundle. The custom fast chunking splits theme code into its own
      // chunk; applying that split to SSR creates a circular chunk dependency
      // (theme -> framework -> theme) and an _export_sfc TDZ crash when Node
      // imports the SSR temp bundle. SSR keeps VitePress' native chunking.
      const isSsr = !!(env.isSsrBuild || config.build?.ssr)
      if (process.env.VITEPRESS_FAST_DEBUG) {
        console.log('[vitepress-fast] plugin config hook', {
          fastHighlight: opts.fastHighlight,
          hasVitepress: !!config.vitepress
        })
      }
      const build = config.build || {}
      const rollup = build.rollupOptions || {}
      const output = rollup.output || {}
      const siteConfig = config.vitepress || globalThis.VITEPRESS_CONFIG
      state.siteConfig = siteConfig
      // VitePress 2 runs Vite 8 / Rolldown: Rollup-only options are rejected
      // or ignored, and the default CSS minifier is lightningcss.
      const rolldown = usesRolldown()
      if (opts.fastGit) patchGitTimestamps(siteConfig)
      if (opts.fastHighlight) patchFastHighlight(siteConfig)
      if (opts.highlight === 'none') patchPlainHighlight(siteConfig)
      if (opts.highlight === 'shiki' && opts.shikiCache !== false)
        patchShikiCache(siteConfig, { save: opts.saveShikiCache })
      const captureSearch = !!(opts.captureSearch || siteConfig?.__vpFastSearchCapture)
      if (opts.cacheTransforms && !rolldown) {
        ensureCache(siteConfig)
        for (const p of config.plugins || []) {
          if (p?.name === 'vitepress') wrapTransform(p, 'vitepress')
          else if (p?.name === 'vite:vue') wrapTransform(p, 'vue')
        }
      } else if (captureSearch) {
        // The search index is derived from the Markdown SFC, so the transform
        // must be observed even when the transform cache is disabled.
        for (const p of config.plugins || []) {
          if (p?.name === 'vitepress') wrapTransform(p, 'vitepress')
        }
      }
      for (const p of config.plugins || []) {
        if (p?.name === 'vitepress:local-search') patchLocalSearchPrecomputed(p, siteConfig)
      }
      const next = {}
      if (opts.noCompressedSize) next.reportCompressedSize = false
      if (opts.cssMinify && !rolldown) next.cssMinify = 'esbuild'
      if (opts.hardlinkPublic) next.copyPublicDir = false
      next.sourcemap = false
      if (opts.treeshake === false) {
        next.rollupOptions = { ...rollup, treeshake: false }
      }
      const stableChunks = opts.stableChunks || siteConfig?.__vpFastStableChunks
      if (!rolldown && (opts.fastChunks || opts.rollupCache || stableChunks)) {
        // Preserve rollupOptions set above (e.g. treeshake: false) instead of
        // clobbering them with the incoming config.
        next.rollupOptions = { ...rollup, ...(next.rollupOptions || {}) }
        if (opts.fastChunks || stableChunks) {
          next.rollupOptions.output = { ...output }
          if (opts.fastChunks && !isSsr) {
            next.rollupOptions.output.manualChunks = makeManualChunks(siteConfig)
          }
          if (stableChunks) {
            next.rollupOptions.output.chunkFileNames = 'assets/chunks/[name].js'
          }
        }
        if (opts.rollupCache) next.rollupOptions.cache ||= state.rollupCache ||= {}
      }
      return {
        build: next,
        ...(opts.ssrNoExternal?.length
          ? { ssr: { noExternal: opts.ssrNoExternal } }
          : {})
      }
    },

    configResolved(resolved) {
      state.resolved = resolved
      if (!resolved.build?.ssr) state.clientResolved = resolved
      for (const p of resolved.plugins || []) {
        if (p?.name === 'vitepress' || p?.name === 'vite:vue') {
          ssrPlugins.set(p, !!resolved.build?.ssr)
        }
      }
      if (opts.profile) {
        console.log(
          `[vitepress-fast] ${resolved.command}${resolved.build?.ssr ? ' ssr' : ''} build; manualChunks=${
            opts.fastChunks ? 'fast' : 'default'
          }`
        )
      }
    },

    transform(code, id) {
      if (!opts.profile) return null
      // Profiling hook is intentionally a no-op transform; timing is collected
      // by the wrapper hooks below.
      return null
    },

    async closeBundle() {
      const clientResolved = state.clientResolved || state.resolved
      // The search index only needs the client build's Markdown SFCs. Write
      // them as soon as that build finishes so the parent can build the index
      // while the workers are still bundling SSR data and rendering pages.
      if (
        opts.captureFile &&
        state.siteConfig?.__vpFastSearchCapture &&
        clientResolved &&
        !clientResolved.build?.ssr
      ) {
        try {
          const map = Object.fromEntries(state.siteConfig.__vpFastSearchCapture)
          fs.mkdirSync(path.dirname(opts.captureFile), { recursive: true })
          const tmp = `${opts.captureFile}.${process.pid}.tmp`
          fs.writeFileSync(tmp, JSON.stringify(map))
          fs.renameSync(tmp, opts.captureFile)
        } catch {}
      }
      if (
        opts.fastHighlight &&
        state.siteConfig?.__vpFastHljsCss &&
        clientResolved &&
        !clientResolved.build?.ssr
      ) {
        fs.mkdirSync(clientResolved.build.outDir, { recursive: true })
        fs.writeFileSync(
          path.join(clientResolved.build.outDir, 'vitepress-fast-hljs.css'),
          state.siteConfig.__vpFastHljsCss
        )
      }
      if (
        opts.hardlinkPublic &&
        !state.publicDone &&
        clientResolved &&
        !clientResolved.build?.ssr &&
        state.siteConfig
      ) {
        state.publicDone = true
        const t = performance.now()
        const result = await linkPublicDir(
          path.join(state.siteConfig.srcDir, 'public'),
          clientResolved.build.outDir
        )
        if (opts.profile || debugCache) {
          console.log(
            `[vitepress-fast] public dir hardlinked: ${result.linked} linked, ${result.copied} copied (${((performance.now() - t) / 1000).toFixed(2)}s)`
          )
        }
      }
      if (opts.profile && opts.fastStatic) {
        console.log(`[vitepress-fast] fastStatic pages: ${state.fastStaticCount}`)
      }
      if (opts.cacheTransforms) {
        state.closes++
        if (state.closes >= 2) saveCache()
      }
      if (!opts.profile || !timings.size) return
      const rows = [...timings.entries()]
        .map(([k, v]) => ({ k, ...v }))
        .sort((a, b) => b.ms - a.ms)
      for (const r of rows) {
        console.log(
          `[vitepress-fast] ${String(Math.round(r.ms)).padStart(7)} ms ${String(r.calls).padStart(6)}x  ${r.k}`
        )
      }
      timings.clear()
    }
  }

  if (opts.profile) {
    for (const hook of ['resolveId', 'load', 'transform']) {
      const original = plugin[hook]
      // Only wrap hooks the plugin actually defines. Wrapping a missing hook
      // would install a function that throws when Vite calls it.
      if (typeof original !== 'function') continue
      plugin[hook] = function (...args) {
        const t = performance.now()
        try {
          const result = original.apply(this, args)
          if (result && typeof result.then === 'function') {
            return result.finally(() => {
              const e = timings.get(hook) || { ms: 0, calls: 0 }
              e.ms += performance.now() - t
              e.calls++
              timings.set(hook, e)
            })
          }
          const e = timings.get(hook) || { ms: 0, calls: 0 }
          e.ms += performance.now() - t
          e.calls++
          timings.set(hook, e)
          return result
        } catch (err) {
          throw err
        }
      }
    }
  }

  return plugin
}

/** Mutate a resolved VitePress site config (used by the CLI / benchmark). */
export function applyToSiteConfig(siteConfig, options = {}) {
  siteConfig.vite ||= {}
  siteConfig.vite.plugins ||= []
  // resolveConfig() can leave `markdown` undefined; VitePress then creates its
  // renderer from an internal default. Shared-build applies options before
  // bundle(), so without an object here the highlight/Shiki patches silently
  // have nowhere to attach.
  siteConfig.markdown ||= {}
  // If the site already registered the plugin in `vite.plugins`, reuse its
  // options. VitePress builds its markdown renderer before Vite config hooks
  // run, so `fastHighlight` must be applied here (onAfterConfigResolve) to
  // affect standard fenced code blocks.
  const existing = siteConfig.vite.plugins.find((p) => p?.name === 'vitepress-fast')
  const opts = normalizeOptions({ ...(existing?.__vpFastOptions || {}), ...options })
  // The plugin instance in `vite.plugins` captured its own options at creation
  // time. Keep that object in sync so later hooks (closeBundle writes the
  // highlight.js stylesheet, for example) see the options chosen here.
  if (existing?.__vpFastOptions) Object.assign(existing.__vpFastOptions, opts)
  if (opts.fastGit) patchGitTimestamps(siteConfig)
  if (opts.fastHighlight) patchFastHighlight(siteConfig)
  if (opts.highlight === 'none') patchPlainHighlight(siteConfig)
  if (opts.highlight === 'shiki' && opts.shikiCache !== false)
    patchShikiCache(siteConfig, { save: opts.saveShikiCache })
  if (opts.concurrency > 0) siteConfig.buildConcurrency = opts.concurrency
  if (opts.noCompressedSize) {
    siteConfig.vite ||= {}
    siteConfig.vite.build ||= {}
    siteConfig.vite.build.reportCompressedSize = false
  }
  if (!existing) siteConfig.vite.plugins.push(vitepressFast(opts))
  return siteConfig
}

export default vitepressFast
