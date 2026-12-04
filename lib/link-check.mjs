// Internal link checker for a finished `dist`.
//
// VitePress validates dead links during a full build, but the sharded build
// renders pages in separate processes, so its dead-link check is disabled.
// This walks the merged HTML and verifies that every <a href> that points
// inside the site resolves to a file on disk (cleanUrls and base included).

import fs from 'node:fs'
import path from 'node:path'

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i
const SKIP_SCHEME = /^(?:mailto|tel|javascript|data|blob):/i

function decodeEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }
  return value.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, entity) => {
    if (entity.startsWith('#')) {
      const hex = entity[1]?.toLowerCase() === 'x'
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    }
    return named[entity.toLowerCase()] ?? match
  })
}

function decodePercent(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function decode(value) {
  return decodePercent(decodeEntities(value))
}

function candidatesFor(input, cleanUrls) {
  const rel = input.replace(/^\.\//, '')
  const out = []
  if (rel === '' || rel === '.' || rel.endsWith('/')) {
    out.push(`${rel === '.' ? '' : rel}index.html`)
    return out
  }
  out.push(rel)
  if (!path.posix.extname(rel)) {
    out.push(`${rel}/index.html`)
    // Only cleanUrls exposes `page` for `page.html`.
    if (cleanUrls) out.push(`${rel}.html`)
  } else if (cleanUrls && rel.endsWith('.html')) {
    out.push(rel.slice(0, -5))
  }
  return out
}

function resolveHref(href, pageRel, options) {  const rawBase = String(options.base || '/').replace(/^\/+|\/+$/g, '')
  const base = rawBase ? `/${rawBase}/` : '/'
  const cleanUrls = !!options.cleanUrls
  const raw = href.trim()
  if (!raw) return null
  // Decode character references before looking for `?` and `#`: `&#35;` and
  // `&#63;` are ordinary URL separators in an HTML attribute. Percent escapes
  // are still decoded only after the split, so `%23` stays part of the path.
  const withEntities = decodeEntities(raw)
  if (EXTERNAL.test(withEntities) || SKIP_SCHEME.test(withEntities)) return null
  const rawHashAt = withEntities.indexOf('#')
  const beforeHash = rawHashAt >= 0 ? withEntities.slice(0, rawHashAt) : withEntities
  const fragment = decodePercent(rawHashAt >= 0 ? withEntities.slice(rawHashAt + 1) : '')
  const rawQueryAt = beforeHash.indexOf('?')
  const pathPart = decodePercent(rawQueryAt >= 0 ? beforeHash.slice(0, rawQueryAt) : beforeHash)
  if (!pathPart && withEntities.startsWith('#')) {
    // A same-page fragment has no path to resolve, but it still needs an
    // anchor check when that option is enabled.
    if (options.checkAnchors && fragment) {
      return { pathPart: '', fragment, candidates: [pageRel] }
    }
    return null
  }
  if (!pathPart) return null

  const roots = []
  if (pathPart.startsWith('/')) {
    const withoutSlash = path.posix.normalize(pathPart.replace(/^\/+/, ''))
    const basePath = base === '/' ? '' : base.slice(1, -1)
    let strippedBase = false
    if (basePath && withoutSlash === basePath) {
      // `/docs` is the site root when base is `/docs/`.
      roots.push('')
      strippedBase = true
    } else if (basePath && withoutSlash.startsWith(basePath + '/')) {
      roots.push(withoutSlash.slice(basePath.length + 1))
      strippedBase = true
    }
    // A root-relative URL may omit the configured base in hand-written links.
    if (!strippedBase) roots.push(withoutSlash)
  } else {
    roots.push(path.posix.normalize(path.posix.join(path.posix.dirname(pageRel), pathPart)))
  }

  const candidates = roots.flatMap((rel) => candidatesFor(rel, cleanUrls))
  return {
    pathPart,
    fragment,
    candidates: [...new Set(candidates)].filter((c) => c && !c.startsWith('../'))
  }
}

function resolveAsset(src, pageRel, options) {
  const raw = decodeEntities(String(src).trim())
  if (!raw || EXTERNAL.test(raw) || SKIP_SCHEME.test(raw)) return null
  const hashAt = raw.indexOf('#')
  const beforeHash = hashAt >= 0 ? raw.slice(0, hashAt) : raw
  const queryAt = beforeHash.indexOf('?')
  const pathPart = decodePercent(queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash)
  if (!pathPart || pathPart.endsWith('/')) return []

  const rawBase = String(options.base || '/').replace(/^\/+|\/+$/g, '')
  const base = rawBase ? `/${rawBase}/` : '/'
  const roots = []
  if (pathPart.startsWith('/')) {
    const withoutSlash = path.posix.normalize(pathPart.replace(/^\/+/, ''))
    const basePath = base === '/' ? '' : base.slice(1, -1)
    let strippedBase = false
    if (basePath && withoutSlash === basePath) {
      roots.push('')
      strippedBase = true
    } else if (basePath && withoutSlash.startsWith(basePath + '/')) {
      roots.push(withoutSlash.slice(basePath.length + 1))
      strippedBase = true
    }
    if (!strippedBase) roots.push(withoutSlash)
  } else {
    roots.push(path.posix.normalize(path.posix.join(path.posix.dirname(pageRel), pathPart)))
  }
  return [...new Set(roots)].filter(
    (rel) => rel && !rel.startsWith('../') && !rel.startsWith('/')
  )
}

function parseAttrs(tag) {
  const attrs = new Map()
  for (const match of tag.matchAll(
    /([^\s"'=<>`/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  )) {
    attrs.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attrs
}

// Asset references that must exist in dist. This is opt-in because themes can
// point `src` at runtime-computed URLs that are intentionally absent.
function assetRefs(html) {
  const refs = []
  for (const match of html.matchAll(
    /<(?:img|script|source|video|audio|track|input|embed|object)\b[^>]*>/gi
  )) {
    const tag = /^<([a-z]+)/i.exec(match[0])?.[1]?.toLowerCase() || ''
    const attrs = parseAttrs(match[0])
    // Only an image input has a fetchable `src`; a text input can carry an
    // unrelated value in that attribute.
    if (tag === 'input' && (attrs.get('type') || '').toLowerCase() !== 'image') continue
    if (tag === 'object') {
      if (attrs.get('data')) refs.push(attrs.get('data'))
      continue
    }
    if (attrs.get('src')) refs.push(attrs.get('src'))
    if (attrs.get('poster')) refs.push(attrs.get('poster'))
    const srcset = attrs.get('srcset')
    if (srcset && !/^\s*data:/i.test(srcset)) {
      for (const candidate of srcset.split(',')) {
        const url = candidate.trim().split(/\s+/)[0]
        if (url) refs.push(url)
      }
    }
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseAttrs(match[0])
    const rel = attrs.get('rel') || ''
    if (!/(?:^|\s)(?:stylesheet|icon|apple-touch-icon|mask-icon|preload|modulepreload|manifest)(?:\s|$)/i.test(rel)) continue
    if (attrs.get('href')) refs.push(attrs.get('href'))
    const imagesrcset = attrs.get('imagesrcset')
    if (imagesrcset && !/^\s*data:/i.test(imagesrcset)) {
      for (const candidate of imagesrcset.split(',')) {
        const url = candidate.trim().split(/\s+/)[0]
        if (url) refs.push(url)
      }
    }
  }
  return refs
}

function anchorSetFor(file, cache) {
  if (cache.has(file)) return cache.get(file)
  const ids = new Set()
  try {
    const html = fs.readFileSync(file, 'utf8')
    for (const match of html.matchAll(
      /\s+id\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi
    )) {
      ids.add(decode(match[1] ?? match[2] ?? match[3] ?? ''))
    }
    // Legacy HTML anchors use <a name="...">; a meta[name] is not an anchor.
    for (const match of html.matchAll(
      /<a\b[^>]*\s+name\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi
    )) {
      ids.add(decode(match[1] ?? match[2] ?? match[3] ?? ''))
    }
  } catch {}
  cache.set(file, ids)
  return ids
}

/**
 * @returns {{
 *   checked:number,
 *   broken:Array<{page:string, href:string, tried:string[], fragment?:string}>,
 *   anchorsChecked:number,
 *   anchorsBroken:number
 * }}
 */
export function checkLinks(distDir, options = {}) {
  const files = new Set()
  const html = []
  const walk = (dir, rel = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(abs, next)
      else {
        files.add(next)
        if (entry.name.endsWith('.html')) html.push(next)
      }
    }
  }
  walk(distDir)

  let checked = 0
  let anchorsChecked = 0
  let anchorsBroken = 0
  let assetsChecked = 0
  let assetsBroken = 0
  const broken = []
  const anchorCache = new Map()
  for (const page of html) {
    let htmlText
    try {
      htmlText = fs.readFileSync(path.join(distDir, page), 'utf8')
    } catch {
      continue
    }
    // VitePress' own dead-link check only looks at page content. Theme links
    // (language switcher, nav) may legitimately point at pages that do not
    // exist for every locale, so scan <main> when the page has one.
    const main = /<main\b[\s\S]*?<\/main>/i.exec(htmlText)
    const scope = options.contentOnly === false ? htmlText : main ? main[0] : htmlText
    for (const match of scope.matchAll(
      /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi
    )) {
      const href = match[1] ?? match[2] ?? match[3] ?? ''
      const resolved = resolveHref(href, page, options)
      if (!resolved) continue
      checked++
      const target = resolved.candidates.find((c) => files.has(c))
      if (!target) {
        broken.push({ page, href, tried: resolved.candidates.slice(0, 4) })
        continue
      }
      if (options.checkAnchors && resolved.fragment && /\.html?$/i.test(target)) {
        anchorsChecked++
        const ids = anchorSetFor(path.join(distDir, target), anchorCache)
        if (!ids.has(decode(resolved.fragment))) {
          anchorsBroken++
          broken.push({
            page,
            href,
            fragment: resolved.fragment,
            tried: [target]
          })
        }
      }
    }
    if (options.checkAssets) {
      for (const ref of assetRefs(htmlText)) {
        const candidates = resolveAsset(ref, page, options)
        // null means external/skipped; an empty array is a path outside the
        // site and is reported as broken.
        if (candidates === null) continue
        assetsChecked++
        const target = candidates.find((c) => files.has(c))
        if (!target) {
          assetsBroken++
          broken.push({ page, href: ref, kind: 'asset', tried: candidates.slice(0, 4) })
        }
      }
    }
  }
  return { checked, broken, anchorsChecked, anchorsBroken, assetsChecked, assetsBroken }
}
