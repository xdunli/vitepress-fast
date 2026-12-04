// Fingerprint every input that can change rendered HTML, so an HTML cache hit
// can never survive a theme/config/plugin change.
//
// Markdown contents are intentionally excluded: every page key already hashes
// its own source. This fingerprint is the slower-moving half (VitePress and
// plugin versions, the config/theme tree, package manifests, Git HEAD and the
// output-affecting config values).

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const SKIP_DIRS = new Set(['dist', 'cache', '.temp', 'node_modules', '.git', 'public'])
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|css|scss|sass|less|styl|json)$/i

export async function computeHtmlFingerprint({ cwd, pluginRoot, cfg, vp, highlight = 'shiki', treeshake = true }) {
  const h = createHash('sha256')
  h.update('vitepress-fast-html-cache-v4')
  h.update(`|highlight@${highlight}`)
  h.update(`|treeshake@${treeshake ? 'on' : 'off'}`)
  h.update(`|vitepress@${vp?.version || 'unknown'}`)
  try {
    h.update(
      `|plugin@${
        JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8')).version || ''
      }`
    )
  } catch {}
  try {
    h.update(fs.readFileSync(path.join(cwd, 'package.json')))
  } catch {}
  try {
    h.update(
      `|git@${execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()}`
    )
  } catch {}
  // Output-affecting config that may come from environment variables or code
  // outside the config directory.
  h.update(
    JSON.stringify({
      base: cfg?.site?.base || '/',
      cleanUrls: !!cfg?.cleanUrls,
      assetsDir: cfg?.assetsDir || '',
      mpa: !!cfg?.mpa,
      srcDir: cfg?.srcDir || '',
      rewrites: cfg?.rewrites?.map || {},
      head: cfg?.site?.head || []
    })
  )

  const cfgDir = cfg?.configPath ? path.dirname(cfg.configPath) : ''
  if (!cfgDir) return h.digest('hex')

  const filePaths = []
  const collect = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) collect(p)
      else filePaths.push(p)
    }
  }
  try {
    collect(cfgDir)
    filePaths.sort()
    const contents = await Promise.all(
      filePaths.map((p) => fs.promises.readFile(p).catch(() => null))
    )
    for (let i = 0; i < filePaths.length; i++) {
      if (contents[i] === null) continue
      h.update(path.relative(cfgDir, filePaths[i]).replace(/\\/g, '/'))
      h.update('\0')
      h.update(contents[i])
    }
    // Config can import a theme or data module from outside `.vitepress`.
    // VitePress exposes those files in `configDeps`; including them avoids a
    // stale HTML cache after such a module changes.
    for (const dep of [...new Set(cfg?.configDeps || [])].sort()) {
      const abs = path.resolve(dep)
      if (abs.startsWith(cfgDir + path.sep)) continue
      if (/[\\/]node_modules[\\/]/.test(abs)) continue
      if (!/\.(?:[cm]?[jt]sx?|json|vue|css|scss|sass|less|styl|md)$/i.test(abs)) continue
      try {
        h.update(path.relative(cwd, abs).replace(/\\/g, '/')).update('\0')
        h.update(await fs.promises.readFile(abs)).update('\0')
      } catch {}
    }

    // Pages can import Vue components or data modules from `srcDir`, outside
    // `.vitepress`. Those files affect SSR output even though the Markdown
    // source did not change, so they belong in the global fingerprint. Page
    // Markdown is still excluded here because each cache key hashes its own
    // source; hashing every page again would make unrelated edits invalidate
    // the whole cache.
    const srcDir = cfg?.srcDir ? path.resolve(cfg.srcDir) : ''
    if (srcDir && srcDir !== cfgDir && fs.existsSync(srcDir)) {
      const sourcePaths = []
      const collectSource = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (SKIP_DIRS.has(entry.name) || entry.name === '.vitepress') continue
          const p = path.join(dir, entry.name)
          if (entry.isDirectory()) collectSource(p)
          else if (SOURCE_FILE.test(entry.name)) sourcePaths.push(p)
        }
      }
      collectSource(srcDir)
      sourcePaths.sort()
      const sourceContents = await Promise.all(
        sourcePaths.map((p) => fs.promises.readFile(p).catch(() => null))
      )
      for (let i = 0; i < sourcePaths.length; i++) {
        if (sourceContents[i] === null) continue
        h.update(path.relative(cwd, sourcePaths[i]).replace(/\\/g, '/')).update('\0')
        h.update(sourceContents[i]).update('\0')
      }
    }
  } catch {}
  return h.digest('hex')
}
