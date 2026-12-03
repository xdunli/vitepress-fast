// Inspect and remove the persistent build cache.
//
// Caches now live outside the installed package, and the optional HTML cache
// keeps one directory per configuration fingerprint. A large site can
// therefore accumulate gigabytes over many theme changes; `vitepress-fast
// cache info` shows what is there and `cache clean` is the explicit reset.

import fs from 'node:fs'
import path from 'node:path'

function emptyStats(dir) {
  return {
    dir,
    exists: false,
    files: 0,
    bytes: 0,
    htmlFiles: 0,
    htmlBytes: 0,
    htmlGenerations: 0,
    htmlGenerationBytes: {},
    groups: {}
  }
}

export function inspectCache(dir) {
  const stats = emptyStats(dir)
  if (!fs.existsSync(dir)) return stats
  stats.exists = true
  const htmlRoot = path.join(dir, 'html')
  try {
    stats.htmlGenerations = fs
      .readdirSync(htmlRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).length
  } catch {}
  const walk = (current, rel = '') => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name)
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(abs, next)
        continue
      }
      let size = 0
      try {
        size = fs.statSync(abs).size
      } catch {
        continue
      }
      stats.files++
      stats.bytes += size
      const top = next.split('/')[0]
      stats.groups[top] ||= { files: 0, bytes: 0 }
      stats.groups[top].files++
      stats.groups[top].bytes += size
      if (next === 'html' || next.startsWith('html/')) {
        stats.htmlFiles++
        stats.htmlBytes += size
        const generation = next.split('/')[1]
        if (generation) {
          stats.htmlGenerationBytes[generation] ||= 0
          stats.htmlGenerationBytes[generation] += size
        }
      }
    }
  }
  try {
    walk(dir)
  } catch {}
  return stats
}

// Top-level entries this package creates. `cache clean` uses this to avoid
// deleting an arbitrary directory when someone mistypes --cache-dir.
const KNOWN_ENTRY =
  /^(?:html|transform-cache\.json\.gz|shiki-cache\.json\.gz|search-index(?:\.v2)?(?:\.meta)?\.json|page-costs\.json|.*\.(?:tmp|part))$/

export function isKnownCacheEntry(name) {
  return KNOWN_ENTRY.test(name)
}

export function cleanCache(dir, options = {}) {
  const before = inspectCache(dir)
  const target = options.htmlOnly ? path.join(dir, 'html') : dir
  if (!fs.existsSync(target)) return { removed: false, ...before }
  // A mistyped --cache-dir can point at a file. inspectCache treats that as an
  // empty directory, so without this guard `cache clean` would delete the file.
  if (!fs.statSync(target).isDirectory()) {
    throw new Error(`refusing to remove non-directory cache entry: ${target}`)
  }
  fs.rmSync(target, { recursive: true, force: true })
  return {
    removed: true,
    dir,
    target,
    files: options.htmlOnly ? before.htmlFiles : before.files,
    bytes: options.htmlOnly ? before.htmlBytes : before.bytes
  }
}
