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
    htmlGenerationBytes: Object.create(null),
    htmlGenerationStats: Object.create(null),
    unknownHtml: [],
    groups: Object.create(null)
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
      .filter((entry) => entry.isDirectory() && /^[a-f0-9]{16}$/.test(entry.name)).length
  } catch {}
  stats.unknownHtml = unknownHtmlEntries(dir)
  const walk = (current, rel = '') => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name)
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(abs, next)
        continue
      }
      let size = 0
      let fileStat
      try {
        fileStat = fs.statSync(abs)
        size = fileStat.size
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
        if (generation && /^[a-f0-9]{16}$/.test(generation)) {
          stats.htmlGenerationBytes[generation] ||= 0
          stats.htmlGenerationBytes[generation] += size
          const generationStat = (stats.htmlGenerationStats[generation] ||= {
            files: 0,
            bytes: 0,
            updatedAt: 0
          })
          generationStat.files++
          generationStat.bytes += size
          generationStat.updatedAt = Math.max(generationStat.updatedAt, fileStat.mtimeMs)
        }
      }
    }
  }
  try {
    walk(dir)
  } catch {}
  return stats
}

// Keep the most recently written HTML generations and remove the rest. The
// HTML cache is keyed by configuration fingerprint, so old generations are
// never reused once the theme/config changes; without a prune they accumulate
// until `cache clean --html-only` removes everything.
export function pruneHtmlGenerations(dir, options = {}) {
  const keep = Number.isInteger(options.keep) ? Math.max(0, options.keep) : 3
  const htmlRoot = path.join(dir, 'html')
  let htmlRootStat
  try {
    htmlRootStat = fs.lstatSync(htmlRoot)
  } catch {
    return { removed: 0, files: 0, bytes: 0, generations: [] }
  }
  // Do not follow a symlinked html/ root: pruning children through the link
  // would delete generations in an unrelated directory.
  if (!htmlRootStat.isDirectory()) {
    return { removed: 0, files: 0, bytes: 0, generations: [] }
  }

  const stats = inspectCache(dir)
  const names = fs
    .readdirSync(htmlRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-f0-9]{16}$/.test(entry.name))
    .map((entry) => entry.name)
  const currentRaw = String(options.currentFp || '').replace(/[\\/]+$/, '')
  const currentName = currentRaw ? path.basename(currentRaw).toLowerCase() : ''
  // Generate directories use the first 16 hex characters of the fingerprint,
  // while callers naturally have the full 64-character hash. Protect both
  // forms so automatic pruning can never delete the generation it just wrote.
  const protectedNames = new Set([currentName, currentName.slice(0, 16)].filter(Boolean))
  const hasProtected = names.some((name) => protectedNames.has(name))
  const candidates = names.filter((name) => !protectedNames.has(name))
  const slots = Math.max(0, keep - (hasProtected ? 1 : 0))
  const kept =
    slots === 0
      ? new Set()
      : new Set(
          candidates
            .sort(
              (a, b) =>
                (stats.htmlGenerationStats[a]?.updatedAt || 0) -
                (stats.htmlGenerationStats[b]?.updatedAt || 0)
            )
            .slice(-slots)
        )
  if (protectedNames.size) {
    for (const name of protectedNames) if (names.includes(name)) kept.add(name)
  }
  const generations = names.filter((name) => !kept.has(name))
  let files = 0
  let bytes = 0
  for (const name of generations) {
    files += stats.htmlGenerationStats[name]?.files || 0
    bytes += stats.htmlGenerationStats[name]?.bytes || 0
    if (!options.dryRun) {
      fs.rmSync(path.join(htmlRoot, name), { recursive: true, force: true })
    }
  }
  return { removed: generations.length, files, bytes, generations, dryRun: !!options.dryRun }
}


// Top-level entries this package creates. `cache clean` uses this to avoid
// deleting an arbitrary directory when someone mistypes --cache-dir. Temp
// names are the known cache files plus a numeric pid suffix, not any `.tmp`.
const KNOWN_ENTRY =
  /^(?:html|(?:transform-cache\.json\.gz|shiki-cache\.json\.gz|search-index(?:\.v2)?(?:\.meta)?\.json|page-costs\.json)(?:(?:\.\d+)?\.(?:tmp|part)|\.dirty)?)$/

export function isKnownCacheEntry(name) {
  return KNOWN_ENTRY.test(name)
}

/** Non-generation names directly under `html/`; prune leaves these alone. */
export function unknownHtmlEntries(dir) {
  const htmlRoot = path.join(dir, 'html')
  try {
    if (!fs.lstatSync(htmlRoot).isDirectory()) return []
    return fs
      .readdirSync(htmlRoot)
      .filter((name) => !/^[a-f0-9]{16}$/.test(name))
  } catch {
    return []
  }
}

export function cleanCache(dir, options = {}) {
  const before = inspectCache(dir)
  const target = options.htmlOnly ? path.join(dir, 'html') : dir
  if (!fs.existsSync(target)) return { removed: false, ...before }
  // A mistyped --cache-dir can point at a file. inspectCache treats that as an
  // empty directory, so without this guard `cache clean` would delete the file.
  // lstat (not stat) so a symlinked cache root cannot redirect the delete to
  // whatever directory it points at.
  const lst = fs.lstatSync(target)
  if (lst.isSymbolicLink()) {
    throw new Error(`refusing to follow a symbolic link cache entry: ${target}`)
  }
  if (!lst.isDirectory()) {
    throw new Error(`refusing to remove non-directory cache entry: ${target}`)
  }
  if (!options.htmlOnly && !options.force) {
    // Base this guard on directory entries, not just files: an empty
    // user-created folder is still not something `cache clean` should delete.
    const unknown = fs
      .readdirSync(target)
      .filter((name) => !isKnownCacheEntry(name))
    if (unknown.length > 0) {
      throw new Error(
        `refusing to clean ${target}: it contains non-cache entries (${unknown
          .slice(0, 3)
          .join(', ')}); pass --force if this really is a cache directory`
      )
    }
  }
  if (options.htmlOnly && !options.force) {
    // `--html-only` must not become a way to delete arbitrary content that
    // happens to live under an `html/` directory. Real generations are named
    // with the first 16 hex characters of the fingerprint.
    const unknown = fs
      .readdirSync(target, { withFileTypes: true })
      .filter((entry) => !/^[a-f0-9]{16}$/.test(entry.name))
      .map((entry) => entry.name)
    if (unknown.length > 0) {
      throw new Error(
        `refusing to clean ${target}: it contains non-cache entries (${unknown
          .slice(0, 3)
          .join(', ')}); pass --force if this really is an HTML cache directory`
      )
    }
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
