// Access to a few internal VitePress functions that `build()` does not export.
//
// VitePress bundles its node entry into a single `chunk-*.js`; the functions we
// need (`bundle`, `renderPage`, `generateMetadataScript`, `generateSitemap`)
// are top-level declarations in that chunk. We write a patched copy that
// appends the missing `export` statement and import that copy — the original
// file is never modified.
//
// This is the same trick `lib/parallel-build.mjs` uses for the client/server
// build. If a future VitePress renames or removes these functions, the caller
// detects it and falls back to the regular per-shard build.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const CANDIDATES = {
  bundle: ['bundle'],
  renderPage: ['renderPage'],
  generateMetadataScript: ['generateMetadataScript'],
  generateSitemap: ['generateSitemap'],
  emitIconsCSS: ['emitIconsCSS'],
  getIconsCSS: ['getIconsCSS'],
  createVitePressPlugin: ['createVitePressPlugin'],
  APP_PATH: ['APP_PATH']
}

function findDecl(source, name) {
  // `function foo(`, `async function foo(`, `const foo =`, `let foo =`
  const patterns = [
    new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(`),
    new RegExp(`(?:^|\\n)\\s*(?:const|let|var)\\s+${name}\\s*=`),
    new RegExp(`(?:^|\\n)\\s*class\\s+${name}\\b`)
  ]
  return patterns.some((re) => re.test(source))
}

export function loadInternals(cwd = process.cwd()) {
  const require = createRequire(path.join(cwd, 'package.json'))
  const nodeDir = path.dirname(require.resolve('vitepress'))
  const chunk = fs
    .readdirSync(nodeDir)
    .filter((f) => f.startsWith('chunk-') && f.endsWith('.js'))
    .find((f) =>
      fs.readFileSync(path.join(nodeDir, f), 'utf8').includes('building client + server bundles')
    )
  if (!chunk) throw new Error('vitepress-fast: internal chunk not found')

  const source = fs.readFileSync(path.join(nodeDir, chunk), 'utf8')
  const found = {}
  for (const [key, names] of Object.entries(CANDIDATES)) {
    found[key] = names.find((name) => findDecl(source, name)) || null
  }
  // generateSitemap / emitIconsCSS are optional (version dependent).
  const required = ['bundle', 'renderPage', 'generateMetadataScript']
  for (const key of required) {
    if (!found[key]) {
      throw new Error(`vitepress-fast: ${key} not found in the VitePress bundle`)
    }
  }

  const exportsList = Object.entries(found)
    .filter(([, name]) => name)
    .map(([key, name]) => `${name} as __vp_${key}`)
    .join(', ')
  // Hash the full source, not its length: two different bundles of equal
  // length with the same exports must never share a stale patched copy.
  const hash = createHash('sha256')
    .update(source)
    .update('\0')
    .update(exportsList)
    .digest('hex')
    .slice(0, 12)
  const target = path.join(nodeDir, `chunk-vitepress-fast-internals-${hash}.mjs`)
  if (!fs.existsSync(target)) {
    // Write-then-rename: concurrent builds must not import a half-written chunk.
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${source}\nexport { ${exportsList} };\n`)
    try {
      fs.renameSync(tmp, target)
    } catch (err) {
      try { fs.unlinkSync(tmp) } catch {}
      throw err
    }
  }
  const mod = import(pathToFileURL(target).href)
  return { module: mod, chunk, found }
}

export async function loadInternalFns(cwd = process.cwd()) {
  const { module, chunk, found } = loadInternals(cwd)
  const m = await module
  const pick = (key) => (found[key] ? m[`__vp_${key}`] : undefined)
  return {
    chunk,
    found,
    bundle: pick('bundle'),
    renderPage: pick('renderPage'),
    generateMetadataScript: pick('generateMetadataScript'),
    generateSitemap: pick('generateSitemap'),
    emitIconsCSS: pick('emitIconsCSS'),
    getIconsCSS: pick('getIconsCSS'),
    createVitePressPlugin: pick('createVitePressPlugin'),
    APP_PATH: pick('APP_PATH')
  }
}
