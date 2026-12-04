// Validate a built `dist` against a reference build (usually plain VitePress).
//
// Usage:
//   node verify-shard.mjs [--out <dist>] [--baseline <dist>]
//
// Defaults: <cwd>/docs/.vitepress/dist and <package>/snapshot/dist.
// Text is compared with tags removed (not replaced by spaces) so Shiki spans
// and highlight.js spans compare equal; `exact` compares the full HTML after
// normalising the build timestamp.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkLinks } from './lib/link-check.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}

const out = path.resolve(arg('out', path.join(process.cwd(), 'docs', '.vitepress', 'dist')))
// When site.base is a subpath, asset URLs are emitted with that prefix while
// files on disk are relative to dist. Strip it so refs compare correctly.
const base = arg('base', '').replace(/^\/+|\/+$/g, '')
const baselineExplicit = argv.includes('--baseline')
const baselineArg = arg('baseline', path.join(here, 'snapshot', 'dist'))
const baseline = fs.existsSync(baselineArg) ? path.resolve(baselineArg) : null
const checkAssets = argv.includes('--check-assets')
const errors = []
let linkStats = null
// An explicitly requested baseline must exist; otherwise every comparison is
// skipped and the script would report a false pass.
if (baselineExplicit && !baseline) errors.push(`baseline missing: ${baselineArg}`)

const walk = (dir, base = dir, outList = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, base, outList)
    else outList.push(path.relative(base, p).replace(/\\/g, '/'))
  }
  return outList
}

const files = walk(out)
const html = files.filter((f) => f.endsWith('.html'))
const apps = files.filter((f) => /^assets\/app\..*\.js$/.test(f))
const search = files.filter((f) => /^assets\/chunks\/@localSearchIndex/.test(f))
let hashmap = {}
try {
  hashmap = JSON.parse(fs.readFileSync(path.join(out, 'hashmap.json'), 'utf8'))
} catch {
  errors.push('hashmap.json missing or invalid')
}

if (!fs.existsSync(path.join(out, '404.html'))) errors.push('404.html missing')
if (!fs.existsSync(path.join(out, 'assets/chunks'))) errors.push('chunks dir missing')
if (!html.length) errors.push('no HTML files')
if (baseline && !Object.keys(hashmap).length) errors.push('hashmap.json has no pages')

// A healthy small site can have an index well below 1 MB; only flag chunks
// that are effectively empty. Override with --min-search-bytes if needed.
const minSearchBytes = Number(arg('min-search-bytes', '100')) || 100
for (const f of search) {
  const size = fs.statSync(path.join(out, f)).size
  if (size < minSearchBytes) errors.push(`search chunk too small: ${f} (${size})`)
}

const normalize = (s) => s.replace(/Build Time [^<]*/g, 'Build Time X')

const text = (s) => {
  const m = /<body[^>]*>([\s\S]*?)<\/body>/.exec(s)
  return (m ? m[1] : s)
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/Build Time [^<]+/g, 'Build Time X')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

const squash = (s) => s.replace(/\s+/g, '')

let compared = 0
let diff = 0
let wsDiff = 0
let exactDiff = 0
let withCode = 0
let highlighted = 0
let shikiPages = 0
let codeBlocksCompared = 0
let codeBlockDiff = 0
for (const rel of html) {
  const raw = fs.readFileSync(path.join(out, rel), 'utf8')
  if ((raw.match(/<pre/g) || []).length > 0) {
    withCode++
    if ((raw.match(/class="hljs-/g) || []).length > 0) highlighted++
    if (raw.includes('class="shiki')) shikiPages++
  }
  if (!baseline) continue
  const b = path.join(baseline, rel)
  if (!fs.existsSync(b)) continue
  compared++
  const baseRaw = fs.readFileSync(b, 'utf8')
  const preCur = raw.match(/<pre[\s\S]*?<\/pre>/g) || []
  const preBase = baseRaw.match(/<pre[\s\S]*?<\/pre>/g) || []
  if (preCur.length || preBase.length) {
    if (preCur.length !== preBase.length) codeBlockDiff++
    else {
      codeBlocksCompared += preCur.length
      for (let i = 0; i < preCur.length; i++) {
        if (preCur[i] !== preBase[i]) {
          codeBlockDiff++
          break
        }
      }
    }
  }
  if (normalize(baseRaw) !== normalize(raw)) {
    exactDiff++
    const baseText = text(baseRaw)
    const curText = text(raw)
    if (baseText !== curText) {
      diff++
      if (squash(baseText) !== squash(curText)) errors.push(`body diff: ${rel}`)
      else wsDiff++
    }
  }
}

// Every asset referenced by an HTML file must exist in dist. Public paths are
// URL-encoded (spaces as %20) while the files on disk are not.
const fileSet = new Set(files)
let assetRefs = 0
let missingRefs = 0
for (const rel of html) {
  const s = fs.readFileSync(path.join(out, rel), 'utf8')
  for (const m of s.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)) {
    assetRefs++
    let ref
    try {
      ref = decodeURIComponent(m[1].replace(/^\//, ''))
    } catch {
      ref = m[1].replace(/^\//, '')
    }
    if (base && ref.startsWith(`${base}/`)) ref = ref.slice(base.length + 1)
    if (!fileSet.has(ref)) {
      missingRefs++
      if (!checkAssets && missingRefs <= 5) errors.push(`missing asset: ${rel} -> ${ref}`)
    }
  }
}

// Internal links: the parallel build disables VitePress' own dead-link check,
// so validate the merged pages here as well.
if (!argv.includes('--no-links')) {
  const links = checkLinks(out, {
    base: arg('base', '/'),
    cleanUrls: argv.includes('--clean-urls'),
    checkAnchors: argv.includes('--check-anchors'),
    checkAssets: argv.includes('--check-assets')
  })
  for (const broken of links.broken.slice(0, 5)) {
    errors.push(
      `broken ${broken.kind === 'asset' ? 'asset' : broken.fragment ? 'anchor' : 'link'}: ${
        broken.page
      } -> ${broken.kind === 'asset' ? broken.href : broken.fragment ? `#${broken.fragment}` : broken.href}`
    )
  }
  if (links.broken.length > 5) {
    errors.push(`... and ${links.broken.length - 5} more broken links`)
  }
  linkStats = {
    checked: links.checked,
    broken: links.broken.length,
    anchorsChecked: links.anchorsChecked,
    anchorsBroken: links.anchorsBroken,
    assetsChecked: links.assetsChecked,
    assetsBroken: links.assetsBroken
  }
}

console.log(
  JSON.stringify(
    {
      out,
      base,
      baseline,
      html: html.length,
      pages: Object.keys(hashmap).length,
      appChunks: apps.length,
      searchChunks: search.map((f) => [path.basename(f), fs.statSync(path.join(out, f)).size]),
      pagesWithCode: withCode,
      pagesWithShiki: shikiPages,
      pagesWithHljs: highlighted,
      compared,
      exactDiff,
      bodyDiff: diff,
      bodyDiffWhitespaceOnly: wsDiff,
      codeBlocksCompared,
      codeBlockDiff,
      assetRefs,
      missingRefs,
      links: linkStats,
      errors: errors.slice(0, 10)
    },
    null,
    2
  )
)
if (errors.length) process.exitCode = 1
