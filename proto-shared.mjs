// Prototype: bundle once, then render pages from the shared bundle.
// Run from the site directory:
//   node proto-shared.mjs <limit> <outDir>
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const cwd = process.cwd()
process.env.NODE_ENV = 'production'
const require = createRequire(path.join(cwd, 'package.json'))
const { resolveConfig } = await import(pathToFileURL(require.resolve('vitepress')).href)

const limit = Number(process.argv[2] || 40)
const outDir = path.resolve(process.argv[3] || '.proto-shared')
const workRoot = path.join(cwd, '.build-tmp', 'proto-shared')
fs.rmSync(workRoot, { recursive: true, force: true })
fs.mkdirSync(workRoot, { recursive: true })

// --- load a patched copy of the internal chunk, exposing the render pipeline
const nodeDir = path.dirname(require.resolve('vitepress'))
const chunk = fs
  .readdirSync(nodeDir)
  .filter((f) => f.startsWith('chunk-') && f.endsWith('.js'))
  .find((f) => fs.readFileSync(path.join(nodeDir, f), 'utf8').includes('building client + server bundles'))
if (!chunk) throw new Error('internal chunk not found')
const source = fs.readFileSync(path.join(nodeDir, chunk), 'utf8')
const patchedFile = path.join(nodeDir, `chunk-vpfast-proto.mjs`)
if (!fs.existsSync(patchedFile)) {
  fs.writeFileSync(
    patchedFile,
    `${source}\nexport { bundle as __bundle, renderPage as __renderPage, generateMetadataScript as __metadata, generateSitemap as __sitemap, getIconsCSS as __iconsCss };\n`
  )
}
const internals = await import(pathToFileURL(patchedFile).href)
const { __bundle, __renderPage, __metadata, __sitemap, __iconsCss } = internals

// --- config
const t0 = Date.now()
const cfg = await resolveConfig(path.join(cwd, 'docs'), 'build', 'production')
if (limit > 0) cfg.pages = cfg.pages.slice(0, limit)
cfg.ignoreDeadLinks = true
cfg.outDir = outDir
cfg.tempDir = path.join(workRoot, 'temp')
cfg.cacheDir = path.join(workRoot, 'cache')
fs.rmSync(cfg.outDir, { recursive: true, force: true })
fs.mkdirSync(cfg.tempDir, { recursive: true })
fs.mkdirSync(cfg.cacheDir, { recursive: true })
console.log(`[proto] pages=${cfg.pages.length} out=${cfg.outDir}`)

// --- bundle once
const tb = Date.now()
const { clientResult, serverResult, pageToHashMap } = await __bundle(cfg, {})
console.log(`[proto] bundle ${((Date.now() - tb) / 1000).toFixed(2)}s`)

// --- render
const tr = Date.now()
const { render } = await import(pathToFileURL(path.join(cfg.tempDir, 'app.js')).href)
const appChunk = clientResult.output.find(
  (c) => c.type === 'chunk' && c.isEntry && c.facadeModuleId?.endsWith('.js')
)
const cssChunk = clientResult.output.find((c) => c.type === 'asset' && c.fileName.endsWith('.css'))
const assets = clientResult.output
  .filter((c) => c.type === 'asset' && !c.fileName.endsWith('.css'))
  .map((c) => cfg.site.base + c.fileName)
const isDefaultTheme = clientResult.output.some(
  (c) =>
    c.type === 'chunk' &&
    c.name === 'theme' &&
    c.moduleIds.some((id) => id.includes('client/theme-default'))
)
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
const metadataScript = __metadata(pageToHashMap, cfg)
const usedIcons = new Set()
let n = 0
for (const page of ['404.md', ...cfg.pages]) {
  await __renderPage(
    render,
    cfg,
    cfg.rewrites.map[page] || page,
    clientResult,
    appChunk,
    cssChunk,
    assets,
    pageToHashMap,
    metadataScript,
    additionalHeadTags,
    usedIcons
  )
  n++
}
console.log(`[proto] rendered ${n} pages in ${((Date.now() - tr) / 1000).toFixed(2)}s`)

// --- finalize
fs.writeFileSync(path.join(cfg.outDir, 'hashmap.json'), JSON.stringify(pageToHashMap))
const icons = require('@iconify-json/simple-icons/icons.json')
const css = __iconsCss(icons, Array.from(usedIcons).sort(), {
  iconSelector: '.vpi-social-{name}',
  commonSelector: '.vpi-social',
  varName: 'icon',
  format: process.env.DEBUG ? 'expanded' : 'compressed',
  mode: 'mask'
}).replace(/[^]*?}\n*/, '')
fs.writeFileSync(path.join(cfg.outDir, 'vp-icons.css'), css)
await __sitemap(cfg)
await cfg.buildEnd?.(cfg)
fs.rmSync(cfg.tempDir, { recursive: true, force: true })
console.log(`[proto] TOTAL ${((Date.now() - t0) / 1000).toFixed(2)}s`)
