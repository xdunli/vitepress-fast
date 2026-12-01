// List pages that contain code blocks.
//
// Two modes:
//   source mode (default)  reads Markdown and reports fenced-block counts and
//                          languages, before `rewrites` are applied.
//   dist mode (`--dist`)   reads a built `dist/` and reports the exact HTML
//                          paths, which is what you want when `rewrites`
//                          flattens or renames the output.
//
// Usage:
//   node list-code-pages.mjs [--root <docs dir>] [--out <file>] [--json]
//   node list-code-pages.mjs --dist <dist dir> [--out <file>] [--json]
//
// Text output is one site-relative path per line; `--json` adds block counts,
// highlighter and marker counts per page.

import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}

const outFile = arg('out', '')
const asJson = argv.includes('--json')
const distDir = arg('dist', '')

const walk = (dir, base = dir, list = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, base, list)
    else list.push(path.relative(base, p).replace(/\\/g, '/'))
  }
  return list
}

function fromDist(dir) {
  const root = path.resolve(dir)
  const pages = []
  for (const rel of walk(root)) {
    if (!rel.endsWith('.html')) continue
    const html = fs.readFileSync(path.join(root, rel), 'utf8')
    const pre = (html.match(/<pre\b/g) || []).length
    if (!pre) continue
    pages.push({
      page: rel,
      blocks: pre,
      highlighter: html.includes('class="shiki')
        ? 'shiki'
        : /class="hljs-/.test(html)
          ? 'hljs'
          : 'plain',
      leaks: (html.match(/\[!code\b/g) || []).length
    })
  }
  return pages.sort((a, b) => b.blocks - a.blocks || a.page.localeCompare(b.page))
}

function fromSource(dir) {
  const root = path.resolve(dir)
  const SKIP = new Set(['.vitepress', 'node_modules', 'public', 'dist', '.git'])
  const pages = []
  const visit = (current) => {
    for (const e of fs.readdirSync(current, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue
      const p = path.join(current, e.name)
      if (e.isDirectory()) {
        visit(p)
        continue
      }
      if (!e.name.endsWith('.md')) continue
      const src = fs.readFileSync(p, 'utf8')
      const blocks = [...src.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].length
      if (!blocks) continue
      const langs = new Set()
      for (const m of src.matchAll(/^```([^\s{]*)/gm)) if (m[1]) langs.add(m[1].toLowerCase())
      pages.push({
        page: path.relative(root, p).replace(/\\/g, '/').replace(/\.md$/, '.html'),
        source: path.relative(root, p).replace(/\\/g, '/'),
        blocks,
        langs: [...langs].sort(),
        annotations: (src.match(/\[!code\b/g) || []).length
      })
    }
  }
  visit(root)
  return pages.sort((a, b) => b.blocks - a.blocks || a.page.localeCompare(b.page))
}

const pages = distDir ? fromDist(distDir) : fromSource(arg('root', path.join(process.cwd(), 'docs')))
const lines = asJson ? JSON.stringify(pages, null, 2) : pages.map((p) => p.page).join('\n') + '\n'

if (outFile) {
  const target = path.resolve(outFile)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, lines)
  const summary = {
    mode: distDir ? 'dist' : 'source',
    root: path.resolve(distDir || arg('root', path.join(process.cwd(), 'docs'))),
    pages: pages.length,
    blocks: pages.reduce((n, p) => n + p.blocks, 0),
    written: target
  }
  if (distDir) {
    summary.byHighlighter = pages.reduce((acc, p) => {
      acc[p.highlighter] = (acc[p.highlighter] || 0) + 1
      return acc
    }, {})
    summary.pagesWithLeakedMarkers = pages.filter((p) => p.leaks).length
  } else {
    summary.pagesWithAnnotations = pages.filter((p) => p.annotations).length
    const langCount = new Map()
    for (const p of pages) for (const l of p.langs) langCount.set(l, (langCount.get(l) || 0) + 1)
    summary.topLanguages = [...langCount].sort((a, b) => b[1] - a[1]).slice(0, 12)
  }
  console.log(JSON.stringify(summary, null, 2))
} else {
  console.log(lines)
}
