import fs from 'node:fs'
import path from 'node:path'

/**
 * Mirror a directory, hard-linking files where the filesystem allows it and
 * copying across devices. Used for `public/` and snapshot restore: both are
 * immutable trees, and linking avoids copying hundreds of megabytes.
 */
export function linkTree(src, dest, options = {}) {
  if (!fs.existsSync(src)) return { linked: 0, copied: 0, files: 0 }
  const skip = options.skip || (() => false)
  let linked = 0
  let copied = 0
  let files = 0
  const walk = (dir, rel = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const from = path.join(dir, entry.name)
      const relPath = rel ? path.join(rel, entry.name) : entry.name
      if (skip(relPath, entry)) continue
      const to = path.join(dest, relPath)
      if (entry.isDirectory()) {
        try {
          if (fs.lstatSync(to).isSymbolicLink()) fs.rmSync(to, { recursive: true, force: true })
        } catch {}
        fs.mkdirSync(to, { recursive: true })
        walk(from, relPath)
      } else {
        fs.mkdirSync(path.dirname(to), { recursive: true })
        files++
        try {
          fs.rmSync(to, { recursive: true, force: true })
          fs.linkSync(from, to)
          linked++
        } catch {
          fs.copyFileSync(from, to)
          copied++
        }
      }
    }
  }
  walk(src)
  return { linked, copied, files }
}
