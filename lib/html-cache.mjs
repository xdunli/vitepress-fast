// Per-page HTML cache used by both the legacy shard workers and the shared
// bundle renderer.
//
// A cache hit writes the stored HTML and rewrites the small set of URLs that
// change between builds (app/style hashes, modulepreload links, metadata
// script and Build Time). Everything else is byte-identical because the key
// covers the page source and a fingerprint of the site configuration.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { rewriteInlineHashMap } from '../shard-merge.mjs'

export function makeHtmlCache(config, dir, fp, options = {}) {
  // The fingerprint becomes a directory name. Only accept the hexadecimal
  // form produced by computeHtmlFingerprint, so a caller cannot pass `..` or
  // an empty string and make the cache write next to (or outside) its root.
  // Normalise case so the directory is always recognisable by cache-info and
  // the automatic generation prune.
  const fingerprint = String(fp).toLowerCase()
  if (!/^[a-f0-9]{16,64}$/.test(fingerprint)) {
    throw new Error(`invalid HTML cache fingerprint: ${JSON.stringify(fp)}`)
  }
  const cacheDir = path.resolve(dir)
  fs.mkdirSync(cacheDir, { recursive: true })
  // The whole cache root can be a symlink; creating a generation below it
  // would write and prune entries in an unrelated directory.
  if (fs.lstatSync(cacheDir).isSymbolicLink()) {
    throw new Error(`refusing to use a symlinked HTML cache root: ${cacheDir}`)
  }
  const cacheRoot = path.join(cacheDir, fingerprint.slice(0, 16))
  fs.mkdirSync(cacheRoot, { recursive: true })
  // A generation directory is disposable cache owned by this plugin. If it is
  // a symlink, writes and revision eviction would operate on an external
  // directory; refuse it instead of following the link.
  if (fs.lstatSync(cacheRoot).isSymbolicLink()) {
    throw new Error(`refusing to use a symlinked HTML cache generation: ${cacheRoot}`)
  }
  const buildTime =
    options.buildTime !== undefined
      ? options.buildTime
      : (() => {
          try {
            return fs.readFileSync(path.join(process.cwd(), '.buildtime'), 'utf8').trim()
          } catch {
            return ''
          }
        })()
  const base = (config.site?.base || '/').replace(/\/?$/, '/')
  const assetsDir =
    String(config.assetsDir || 'assets').replace(/^\/+|\/+$/g, '') || 'assets'
  const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sourceOf = (page) => config.rewrites?.inv?.[page] || page
  const keyOf = (src) =>
    createHash('sha256').update(src).update('\0').update(fingerprint).digest('hex').slice(0, 16)
  const fileOf = (source, key) =>
    path.join(
      cacheRoot,
      `${source.replace(/[\\/]/g, '__')}.${createHash('sha1').update(source).digest('hex').slice(0, 8)}.${key}.html`
    )
  const stemOf = (source) =>
    `${source.replace(/[\\/]/g, '__')}.${createHash('sha1').update(source).digest('hex').slice(0, 8)}`
  // Saving is called once per rendered page. Scan the generation once, then
  // keep the index current, instead of rescanning every file for every page.
  let entryIndex = null
  const indexedEntries = () => {
    if (entryIndex) return entryIndex
    entryIndex = new Map()
    for (const name of fs.readdirSync(cacheRoot)) {
      const match = /^(.*)\.[a-f0-9]{16}\.html$/.exec(name)
      if (!match) continue
      if (!entryIndex.has(match[1])) entryIndex.set(match[1], new Set())
      entryIndex.get(match[1]).add(name)
    }
    return entryIndex
  }
  // Keep one revision per source. A hit can discover an older revision that a
  // crash or an old plugin version left behind, so eviction runs on both the
  // save and the hit path instead of only when a page is rendered again.
  const evictOthers = (source, keep) => {
    const stem = stemOf(source)
    const index = indexedEntries()
    const previous = index.get(stem)
    if (previous) {
      for (const name of previous) {
        if (name === keep) continue
        try {
          fs.unlinkSync(path.join(cacheRoot, name))
        } catch {}
      }
    }
    index.set(stem, new Set([keep]))
  }
  const outOf = (page) => path.join(config.outDir, page.replace(/\.md$/, '.html'))
  const norm = (p) => String(p).replace(/\\/g, '/')
  // Small, cheap counters for callers that want to report cache effectiveness.
  // A miss is any page that reaches the real renderer, including unreadable
  // entries and pages whose source no longer exists.
  const stats = { hits: 0, misses: 0, saves: 0 }
  const miss = () => {
    stats.misses += 1
    return false
  }

  return {
    stats,
    apply(page, cfg, ctx = {}) {
      const source = sourceOf(page)
      let src
      try {
        src = fs.readFileSync(path.join(cfg.srcDir, source), 'utf8')
      } catch {
        return miss()
      }
      const file = fileOf(source, keyOf(src))
      if (!fs.existsSync(file)) return miss()
      let html
      try {
        html = fs.readFileSync(file, 'utf8')
      } catch {
        return miss()
      }
      if (!html.includes('<html') || !html.includes('</html>')) {
        // A truncated cache entry (interrupted write, full disk) must never
        // become a successful page. Drop it and fall through to a real render.
        try {
          fs.unlinkSync(file)
        } catch {}
        return miss()
      }

      // Cache hits skip renderPage(), so VitePress never gets to collect the
      // social icons on this page. Recover them from the stored markup or the
      // final vp-icons.css loses every icon that only appeared on cached pages.
      if (ctx.usedIcons instanceof Set || ctx.usedIcons instanceof Map) {
        for (const match of html.matchAll(/\bvpi-social-([a-zA-Z0-9_-]+)/g)) {
          if (ctx.usedIcons instanceof Set) ctx.usedIcons.add(match[1])
          else ctx.usedIcons.set(match[1], true)
        }
      }

      // 1. Head links measured against this build's chunk names.
      if (ctx.appChunk?.fileName) {
        // Keep any extra attributes (crossorigin, nonce, ...) but swap the
        // content-hashed app URL for this build's chunk; a stale URL breaks
        // the whole page after a cache hit.
        html = html.replace(
          new RegExp(
            `(<script\\b[^>]*\\bsrc=")[^"]*${escapeRe(
              assetsDir
            )}\\/app\\.[^"]*\\.js("[^>]*><\\/script>)`
          ),
          (_, before, after) => `${before}${base}${ctx.appChunk.fileName}${after}`
        )
      }
      if (ctx.cssChunk?.fileName) {
        html = html.replace(
          new RegExp(
            `(<link rel="preload stylesheet" href=")[^"]*${escapeRe(
              assetsDir
            )}\\/style\\.[^"]*\\.css("[^>]*>)`
          ),
          (_, before, after) => `${before}${base}${ctx.cssChunk.fileName}${after}`
        )
      }
      const font = (ctx.additionalHeadTags || []).find(
        ([tag, attrs]) => tag === 'link' && attrs?.as === 'font'
      )?.[1]?.href
      if (font) {
        html = html.replace(
          /<link rel="preload" href="[^"]*inter-roman-latin[^"]*" as="font"[^>]*>/,
          (tag) => tag.replace(/href="[^"]*"/, () => `href="${font}"`)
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
      if (!pageChunk && process.env.VITEPRESS_FAST_DEBUG) {
        console.log(
          `[vitepress-fast] html cache: no page chunk for ${source} (${output.length} outputs)`
        )
      }
      const pageLean = pageChunk
        ? pageChunk.fileName.endsWith('.lean.js')
          ? pageChunk.fileName
          : pageChunk.fileName.replace(/\.js$/, '.lean.js')
        : ''
      const imports = [
        ...(ctx.appChunk?.imports || []),
        ...(ctx.appChunk?.dynamicImports || []),
        ...(pageChunk?.imports || []),
        ...(pageChunk?.dynamicImports || [])
      ]
      const preload = [...new Set([...imports, pageLean].filter(Boolean))]
      // Drop the stale preload block but keep its position: a normal render
      // emits modulepreload links before the inline theme scripts. Inserting
      // the replacement at `</head>` would be valid but changes the document
      // order and makes an HTML-cache build differ unnecessarily from a fresh
      // build.
      let preloadSlot = ''
      const slotMarker = '<!--vitepress-fast-preload-slot-->'
      html = html.replace(
        new RegExp(
          `(\\n[ \\t]*)?<link rel="(?:modulepreload|prefetch)"[^>]*href="[^"]*${escapeRe(
            assetsDir
          )}\\/[^"]*"[^>]*>`,
          'g'
        ),
        (tag, lead) => {
          if (preloadSlot) return ''
          preloadSlot = tag
          return `${lead || ''}${slotMarker}`
        }
      )
      if (preload.length) {
        const tags = preload
          .map((f) => `<link rel="modulepreload" href="${base}${f}">`)
          .join('\n    ')
        if (preloadSlot) html = html.replace(slotMarker, () => tags)
        else html = html.replace('</head>', () => `    ${tags}\n  </head>`)
      } else {
        html = html.replace(new RegExp(`(?:\\n[ \\t]*)?${slotMarker}`), '')
      }

      // 3. Metadata chunk and the footer Build Time.
      if (ctx.metadataScript?.html) {
        html = html.replace(
          /<script[^>]*src="[^"]*metadata\.[a-f0-9]+\.js"[^>]*><\/script>/,
          () => ctx.metadataScript.html
        )
      }
      // Only the theme footer carries the build timestamp. A page may mention
      // the literal words "Build Time" in prose or a code block; rewriting
      // those on a cache hit would make the output differ from a fresh render.
      if (buildTime) {
        html = html.replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/g, (footer) =>
          footer.replace(/Build Time [^<]*/g, () => `Build Time ${buildTime}`)
        )
      }

      // VitePress 1.6 inlines the complete page hash map into every page.
      // The cache key deliberately excludes Markdown pages, so adding a page
      // (or changing another page's hash) must refresh this map on a hit;
      // otherwise client navigation from a cached page cannot find the new
      // route in the shared build, which has no shard merge pass to fix it.
      if (ctx.pageToHashMap) {
        const map =
          ctx.pageToHashMap instanceof Map
            ? Object.fromEntries(ctx.pageToHashMap)
            : ctx.pageToHashMap
        // An empty map would wipe every route from a cached page; only rewrite
        // when the renderer actually supplied entries.
        if (Object.keys(map).length) {
          const next = rewriteInlineHashMap(html, JSON.stringify(map))
          if (next) html = next
        }
      }

      const out = outOf(page)
      try {
        fs.mkdirSync(path.dirname(out), { recursive: true })
        fs.writeFileSync(out, html)
      } catch {
        // A read-only or full output directory must not turn an optional
        // cache into a build failure; fall through to the normal renderer.
        return miss()
      }
      try {
        evictOthers(source, path.basename(file))
      } catch {}
      stats.hits += 1
      return true
    },
    save(page, cfg) {
      let tmp = ''
      try {
        const source = sourceOf(page)
        const src = fs.readFileSync(path.join(cfg.srcDir, source), 'utf8')
        const html = fs.readFileSync(outOf(page), 'utf8')
        const target = fileOf(source, keyOf(src))
        tmp = `${target}.${process.pid}.tmp`
        fs.writeFileSync(tmp, html)
        fs.renameSync(tmp, target)
        tmp = ''
        // A page that changes repeatedly would otherwise leave one cache file
        // per revision forever. Keep only the entry for the current source so
        // one generation stays proportional to the number of pages.
        evictOthers(source, path.basename(target))
        stats.saves += 1
      } catch {
        if (tmp) {
          try {
            fs.unlinkSync(tmp)
          } catch {}
        }
      }
    }
  }
}
