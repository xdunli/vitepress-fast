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

function decode(value) {
  const withEntities = value.replace(/&amp;/g, '&').replace(/&#38;/g, '&')
  try {
    return decodeURIComponent(withEntities)
  } catch {
    return withEntities
  }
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

function resolveHref(href, pageRel, options) {
  const base = options.base && options.base !== '/' ? options.base.replace(/\/?$/, '/') : '/'
  const cleanUrls = !!options.cleanUrls
  const url = decode(href.trim())
  if (!url || url.startsWith('#') || EXTERNAL.test(url) || SKIP_SCHEME.test(url)) return null
  const pathPart = url.split('#')[0].split('?')[0]
  if (!pathPart) return null

  const roots = []
  if (pathPart.startsWith('/')) {
    const withoutSlash = pathPart.replace(/^\/+/, '')
    if (base !== '/' && withoutSlash.startsWith(base.slice(1))) {
      roots.push(withoutSlash.slice(base.length - 1))
    }
    // A root-relative URL may omit the configured base in hand-written links.
    roots.push(withoutSlash)
  } else {
    roots.push(path.posix.normalize(path.posix.join(path.posix.dirname(pageRel), pathPart)))
  }

  const candidates = roots.flatMap((rel) => candidatesFor(rel, cleanUrls))
  return { pathPart, candidates: [...new Set(candidates)].filter((c) => c && !c.startsWith('../')) }
}

/**
 * @returns {{checked:number, broken:Array<{page:string, href:string, tried:string[]}>}}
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
  const broken = []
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
    for (const match of scope.matchAll(/<a\b[^>]*\bhref="([^"]*)"/gi)) {
      const resolved = resolveHref(match[1], page, options)
      if (!resolved) continue
      checked++
      if (resolved.candidates.some((c) => files.has(c))) continue
      broken.push({ page, href: match[1], tried: resolved.candidates.slice(0, 4) })
    }
  }
  return { checked, broken }
}
