// Patch a copy of the VitePress node chunk so `renderPage` consults an opt-in
// per-page HTML cache. A hit writes the cached HTML and skips SSR; the cache
// helper (installed by the worker) also rewrites the head asset links to the
// current build's app/CSS/page chunks, because those hashes are not stable
// across builds.
//
// VitePress 1.x only; the caller checks the version.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(path.join(process.cwd(), 'package.json'))

export async function createHtmlCacheBuild() {
  const nodeDir = path.dirname(require.resolve('vitepress'))
  const sourceFile = fs
    .readdirSync(nodeDir)
    .filter((f) => f.startsWith('chunk-') && f.endsWith('.js'))
    .map((f) => path.join(nodeDir, f))
    .find((f) => fs.readFileSync(f, 'utf8').includes('building client + server bundles'))
  if (!sourceFile) throw new Error('[vitepress-fast] cannot locate VitePress bundle function')
  let source = fs.readFileSync(sourceFile, 'utf8')
  if (!source.includes('async function renderPage(')) {
    throw new Error('[vitepress-fast] renderPage layout changed; HTML cache not applied')
  }
  source = source.replace('async function renderPage(', 'async function __vpOriginalRenderPage(')
  source += `
async function renderPage(...args) {
  const config = args[1]
  const page = args[2]
  const cache = config && config.__vpFastHtmlCache
  if (cache) {
    const hit = cache.apply(page, config, {
      result: args[3],
      appChunk: args[4],
      cssChunk: args[5],
      pageToHashMap: args[7],
      metadataScript: args[8],
      additionalHeadTags: args[9]
    })
    if (hit) return
  }
  await __vpOriginalRenderPage(...args)
  if (cache) cache.save(page, config)
}
`
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 12)
  const target = path.join(nodeDir, `chunk-vitepress-fast-html-${hash}.mjs`)
  if (!fs.existsSync(target)) {
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, source)
    fs.renameSync(tmp, target)
  }
  const mod = await import(pathToFileURL(target).href)
  return { ...mod, build: mod.build || mod.b }
}
