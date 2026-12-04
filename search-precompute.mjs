// Generate the complete local-search index once, so every shard can embed the
// same full index even though it only renders a subset of the pages.
//
// VitePress 1.x and 2.x differ here in three ways that matter:
//   * 2.x uses MarkdownItAsync, so the page has to be rendered with
//     `renderAsync()`.
//   * 2.x supports per-locale `markdown` options, merged with
//     `mergeMarkdownLocales()`.
//   * 2.x tokenizes CJK text with Intl.Segmenter; the index and the browser
//     must use the same tokenizer or Chinese/Japanese queries will not match.
//
// Rendering every page is the expensive part; the parent then assembles the
// index. (Splitting this across child processes was measured and is not worth
// it: the per-page Markdown render is cheap compared to process startup.)
//
// Usage:
//   node search-precompute.mjs [--root <site>] [--out <file>]

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { vitepressInfo } from './lib/vp-compat.mjs'

const cwd = process.cwd()
const require = createRequire(path.join(cwd, 'package.json'))
const vp = vitepressInfo(cwd)
const vpModule = await import(pathToFileURL(require.resolve('vitepress')).href)
const { resolveConfig, createMarkdownRenderer, mergeMarkdownLocales } = vpModule
const MiniSearch = createRequire(require.resolve('vitepress'))('minisearch')

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const outFile = path.resolve(arg('out', path.join(cwd, '.build-tmp', 'search-index.json')))
const root = path.resolve(arg('root', path.join(cwd, 'docs')))
const limit = Number(arg('limit', '0')) || 0

const cfg = await resolveConfig(root, 'build', 'production')
if (limit > 0) cfg.pages = cfg.pages.slice(0, limit)
const srcDir = cfg.srcDir
const cleanUrls = !!cfg.cleanUrls
const base = cfg.site.base || '/'
const searchOptions = cfg.site.themeConfig?.search?.options || {}

// Mirrors the tokenizer VitePress 2 uses in the browser and when building its
// own index. Splits on whitespace/punctuation, then segments runs of Han,
// Hiragana and Katakana with Intl.Segmenter.
const SPACE_OR_PUNCTUATION_RE = /[\n\r\p{Z}\p{P}]+/u
const UNSPACED_RUN_RE =
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]+|[^\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]+/gu
const UNSPACED_START_RE = /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u
let segmenter
function tokenizeSearchText(text) {
  const terms = String(text).split(SPACE_OR_PUNCTUATION_RE)
  if (typeof Intl.Segmenter !== 'function') return terms
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' })
  return terms.flatMap(
    (term) =>
      term.match(UNSPACED_RUN_RE)?.flatMap((run) =>
        UNSPACED_START_RE.test(run)
          ? Array.from(segmenter.segment(run), (part) => part.segment)
          : run
      ) ?? term
  )
}

const headingRegex = /<h(\d*).*?>(.*?<a.*? href="#.*?".*?>.*?<\/a>)<\/h\1>/gi
const headingContentRegex = /(.*?)<a.*? href="#(.*?)".*?>.*?<\/a>/i
const clearHtmlTags = (s) => s.replace(/<[^>]*>/g, '')

function* splitSections(html) {
  const result = html.split(headingRegex)
  result.shift()
  let parentTitles = []
  for (let i = 0; i < result.length; i += 3) {
    const level = parseInt(result[i]) - 1
    const heading = result[i + 1]
    const headingResult = headingContentRegex.exec(heading)
    const title = clearHtmlTags(headingResult?.[1] ?? '').trim()
    const anchor = headingResult?.[2] ?? ''
    const content = result[i + 2]
    // Keep heading-only sections: their titles are still searchable.
    if (!title && !content) continue
    let titles = parentTitles.slice(0, level)
    titles[level] = title
    titles = titles.filter(Boolean)
    yield { anchor, titles, text: clearHtmlTags(content || '') }
    // Drop ancestors deeper than the current heading before recording it,
    // otherwise a later shallow heading keeps stale breadcrumbs.
    parentTitles = parentTitles.slice(0, level)
    parentTitles[level] = title
  }
}

function processIncludes(src, file) {
  return src.replace(/<!--\s*@include:\s*(.*?)\s*-->/g, (m, p) => {
    try {
      let target = p.trim()
      target = target.replace(/\{[\d,]*\}$/, '').replace(/#[\w-]+$/, '')
      const abs = target.startsWith('/')
        ? path.join(srcDir, target)
        : path.resolve(path.dirname(file), target)
      return fs.readFileSync(abs, 'utf8')
    } catch {
      return m
    }
  })
}

function docId(file) {
  const relFile = path.relative(srcDir, file).replace(/\\/g, '/')
  const mapped = cfg.rewrites.map[relFile] || relFile
  // VitePress 2 dropped the `base` prefix here; keep 1.x output unchanged.
  let id = vp.isV2 ? `/${mapped}` : path.join(base, mapped).replace(/\\/g, '/')
  id = id.replace(/(^|\/)index\.md$/, '$1')
  id = id.replace(/\.md$/, cleanUrls ? '' : '.html')
  return id
}

function localeFor(page) {
  const target = vp.isV2 ? cfg.rewrites.map[page] || page : page
  const locales = Object.keys(cfg.site.locales || {})
  for (const key of locales) {
    if (key === 'root') continue
    if (target === key || target.startsWith(`${key}/`)) return key
  }
  return 'root'
}

async function collectDocs(pages) {
  const markdownOptions = vp.isV2
    ? mergeMarkdownLocales(cfg.markdown, cfg.site.locales)
    : cfg.markdown
  const md = await createMarkdownRenderer(
    srcDir,
    {
      ...markdownOptions,
      // Search text does not need syntax highlighting; this avoids Shiki.
      highlight: (str) =>
        String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    },
    base,
    cfg.logger,
    vp.isV2 ? cfg.publicDir : undefined
  )
  const renderPage = async (src, env) =>
    typeof md.renderAsync === 'function' ? md.renderAsync(src, env) : md.render(src, env)

  // Read all source files in parallel; render sequentially since the
  // Markdown renderer may hold per-call state.
  const raws = await Promise.all(
    pages.map(async (page) => {
      const file = path.join(srcDir, page)
      if (!fs.existsSync(file)) return null
      const raw = await fs.promises.readFile(file, 'utf8')
      return { page, raw: processIncludes(raw, file), file }
    })
  )
  const docs = []
  for (const entry of raws) {
    // A configured page can be missing (stale generated page list); skip it
    // instead of destructuring null and aborting the whole index build.
    if (!entry) continue
    const { page, raw, file } = entry
    if (!raw) continue
    const locale = localeFor(page)
    const env = {
      path: file,
      relativePath: page,
      cleanUrls,
      ...(vp.isV2 ? { localeIndex: locale } : {})
    }
    const html = await renderPage(raw, env)
    if (env.frontmatter?.search === false) continue
    const idBase = docId(file)
    for (const section of splitSections(html)) {
      if (!section || !(section.text || section.titles)) continue
      docs.push({
        locale,
        id: section.anchor ? `${idBase}#${section.anchor}` : idBase,
        text: section.text,
        title: section.titles.at(-1),
        titles: section.titles.slice(0, -1)
      })
    }
  }
  return docs
}

const t0 = Date.now()
const tRender = Date.now()
const docs = await collectDocs(cfg.pages)
const renderTime = (Date.now() - tRender) / 1000

const tIndex = Date.now()
const indexes = new Map()
for (const doc of docs) {
  let index = indexes.get(doc.locale)
  if (!index) {
    index = new MiniSearch({
      fields: ['title', 'titles', 'text'],
      storeFields: ['title', 'titles'],
      ...(vp.isV2 ? { tokenize: tokenizeSearchText } : {}),
      ...(searchOptions.miniSearch?.options || {})
    })
    indexes.set(doc.locale, index)
  }
  index.add({ id: doc.id, text: doc.text, title: doc.title, titles: doc.titles })
}

const out = Object.create(null)
for (const [locale, index] of indexes) out[locale] = JSON.stringify(index)
fs.mkdirSync(path.dirname(outFile), { recursive: true })
// Write-then-rename: shard workers poll for this file while it is generated.
const tmpFile = `${outFile}.${process.pid}.tmp`
try {
  fs.writeFileSync(tmpFile, JSON.stringify(out))
  fs.renameSync(tmpFile, outFile)
} catch (err) {
  try {
    fs.rmSync(tmpFile, { force: true })
  } catch {}
  throw err
}
console.log(
  `[search-precompute] vitepress=${vp.version} locales=${Object.keys(out).join(',')} bytes=${fs.statSync(outFile).size} render=${renderTime.toFixed(2)}s index=${((Date.now() - tIndex) / 1000).toFixed(2)}s time=${((Date.now() - t0) / 1000).toFixed(2)}s`
)
