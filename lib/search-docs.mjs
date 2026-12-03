// Search index construction shared by the HTML-capture path.
//
// VitePress' local search indexes the Markdown-rendered page HTML. The shard
// builds already produce that HTML as part of the Vue SFC, so we can extract
// it from the transform cache instead of rendering every page a second time.

import path from 'node:path'
import { createRequire } from 'node:module'

const headingRegex = /<h(\d*).*?>(.*?<a.*? href="#.*?".*?>.*?<\/a>)<\/h\1>/gi
const headingContentRegex = /(.*?)<a.*? href="#(.*?)".*?>.*?<\/a>/i
const clearHtmlTags = (s) => s.replace(/<[^>]*>/g, '')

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

export function* splitSections(html) {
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

export function createSearchContext(cfg, vp) {
  return {
    cfg,
    vp,
    srcDir: cfg.srcDir,
    base: cfg.site.base || '/',
    cleanUrls: !!cfg.cleanUrls,
    searchOptions: cfg.site.themeConfig?.search?.options || {}
  }
}

function docId(ctx, page) {
  const mapped = ctx.cfg.rewrites.map[page] || page
  let id = ctx.vp.isV2 ? `/${mapped}` : path.join(ctx.base, mapped).replace(/\\/g, '/')
  id = id.replace(/(^|\/)index\.md$/, '$1')
  id = id.replace(/\.md$/, ctx.cleanUrls ? '' : '.html')
  return id
}

function localeFor(ctx, page) {
  const target = ctx.vp.isV2 ? ctx.cfg.rewrites.map[page] || page : page
  const locales = Object.keys(ctx.cfg.site.locales || {})
  for (const key of locales) {
    if (key === 'root') continue
    if (target === key || target.startsWith(`${key}/`)) return key
  }
  return 'root'
}

/** Turn one page's rendered HTML into search documents. */
export function docsFromHtml(ctx, page, html) {
  const locale = localeFor(ctx, page)
  const idBase = docId(ctx, page)
  const docs = []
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
  return docs
}

export function buildSearchIndex(ctx, docs) {
  const require = createRequire(path.join(ctx.cfg.root, 'package.json'))
  const MiniSearch = createRequire(require.resolve('vitepress'))('minisearch')
  const indexes = new Map()
  for (const doc of docs) {
    let index = indexes.get(doc.locale)
    if (!index) {
      index = new MiniSearch({
        fields: ['title', 'titles', 'text'],
        storeFields: ['title', 'titles'],
        ...(ctx.vp.isV2 ? { tokenize: tokenizeSearchText } : {}),
        ...(ctx.searchOptions.miniSearch?.options || {})
      })
      indexes.set(doc.locale, index)
    }
    index.add({ id: doc.id, text: doc.text, title: doc.title, titles: doc.titles })
  }
  const out = {}
  for (const [locale, index] of indexes) out[locale] = JSON.stringify(index)
  return out
}
