import fs from 'node:fs'
import path from 'node:path'

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, base, out)
    else out.push({ abs: p, rel: path.relative(base, p).replace(/\\/g, '/') })
  }
  return out
}

/**
 * Prepare the final output directory and the state shared by partial merges.
 * Shards are merged as soon as each worker exits, so the hardlink I/O overlaps
 * with the remaining shards' rendering instead of running afterwards.
 */
export function createMergeState(finalOut) {
  // Windows file locking (antivirus, indexers, a concurrent build) can make
  // the recursive delete fail transiently; retry instead of aborting the
  // whole build.
  fs.rmSync(finalOut, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
  fs.mkdirSync(finalOut, { recursive: true })
  return { finalOut, seen: new Set(), metadataFiles: [], skipped: 0 }
}

export function mergeShardPartial(shardDir, state, shardIndex) {
  const src = path.join(shardDir, 'dist')
  if (!fs.existsSync(src)) throw new Error(`missing shard dist: ${src}`)
  // Collect the accepted files first, creating each target directory once:
  // a recursive mkdirSync per file (thousands per shard) is a fixed cost on
  // Windows, where each call stats every path component.
  const accepted = []
  const dirs = new Set()
  for (const { abs, rel } of walk(src)) {
    if (rel === 'hashmap.json') continue
    if (rel === '404.html' && state.seen.has(rel)) {
      state.skipped++
      continue
    }
    // Vite filenames are content-hashed, and static/public paths are identical
    // across shards. Same relative path can therefore be linked once.
    if (state.seen.has(rel)) continue
    state.seen.add(rel)
    const to = path.join(state.finalOut, rel)
    dirs.add(path.dirname(to))
    accepted.push({ abs, rel, to })
  }
  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true })
  for (const { abs, rel, to } of accepted) {
    try {
      fs.linkSync(abs, to)
    } catch {
      fs.copyFileSync(abs, to)
    }
    if (/^assets\/chunks\/metadata\.[a-f0-9]{8}\.js$/.test(rel)) state.metadataFiles.push(rel)
  }
}

// Each shard's VitePress build emits a sitemap containing only its own page
// subset. The file-level dedup in mergeShardPartial keeps only shard 0's copy,
// so merge the <url> entries from every shard here. Write via rename: the
// kept file is a hard link into shard 0's dist and must not be modified in
// place.
function mergeSitemaps(shardDirs, finalOut, log) {
  const target = path.join(finalOut, 'sitemap.xml')
  if (!fs.existsSync(target)) return
  let head = null
  let tail = ''
  const entries = new Map()
  for (const shardDir of shardDirs) {
    const file = path.join(shardDir, 'dist', 'sitemap.xml')
    if (!fs.existsSync(file)) continue
    const xml = fs.readFileSync(file, 'utf8')
    const urlRe = /<url>[\s\S]*?<\/url>/g
    let m
    let found = false
    while ((m = urlRe.exec(xml))) {
      found = true
      const block = m[0]
      const loc = /<loc>([\s\S]*?)<\/loc>/.exec(block)?.[1] || block
      if (!entries.has(loc)) entries.set(loc, block)
    }
    if (!found || head !== null) continue
    const first = xml.indexOf('<url>')
    const last = xml.lastIndexOf('<\/url>')
    head = xml.slice(0, first)
    tail = xml.slice(last + '</url>'.length)
  }
  if (head === null) return
  const merged = head + [...entries.values()].join('\n  ') + tail
  const tmp = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, merged)
    fs.renameSync(tmp, target)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
    throw err
  }
  log(`sitemap: merged ${entries.size} URLs from ${shardDirs.length} shards`)
}

/**
 * VitePress 1.6 inlines the page hash map into every HTML file:
 *   window.__VP_HASH_MAP__=JSON.parse("{\"index.md\":\"...\"}")
 * A shard only knows its own pages, so after merging every page must be given
 * the union or client-side navigation to another shard fails. VitePress 2
 * uses a metadata chunk instead, which is rewritten above.
 */
const INLINE_HASH_MAP_RE = /window\.__VP_HASH_MAP__=JSON\.parse\(("(?:\\.|[^"\\])*")\)/

export function rewriteInlineHashMap(html, hashmapJson) {
  if (typeof html !== 'string' || !html.includes('__VP_HASH_MAP__')) return null
  const next = html.replace(
    INLINE_HASH_MAP_RE,
    () => `window.__VP_HASH_MAP__=JSON.parse(${JSON.stringify(hashmapJson)})`
  )
  return next === html ? null : next
}

export async function finalizeMerge(shardDirs, state, log = console.log) {
  // A page path such as `__proto__.md` must stay an ordinary key when the
  // shard maps are unioned; a null-prototype object has no setter to trigger.
  const hashmap = Object.create(null)
  const shardHashmaps = await Promise.all(
    shardDirs.map(async (shardDir) => {
      const f = path.join(shardDir, 'dist', 'hashmap.json')
      if (!fs.existsSync(f)) return {}
      try {
        return JSON.parse(await fs.promises.readFile(f, 'utf8'))
      } catch {
        return {}
      }
    })
  )
  for (const h of shardHashmaps) Object.assign(hashmap, h)
  fs.writeFileSync(path.join(state.finalOut, 'hashmap.json'), JSON.stringify(hashmap))

  // Each shard emits its own metadata chunk with only that shard's hash map,
  // and each page's HTML points at its shard's chunk. Write the merged (full)
  // map into each chunk filename instead of rewriting every HTML file.
  if (state.metadataFiles.length) {
    let template = null
    for (const shardDir of shardDirs) {
      const assets = path.join(shardDir, 'dist', 'assets', 'chunks')
      if (!fs.existsSync(assets)) continue
      const meta = fs.readdirSync(assets).find((f) => /^metadata\.[a-f0-9]{8}\.js$/.test(f))
      if (meta) {
        template = fs.readFileSync(path.join(assets, meta), 'utf8')
        break
      }
    }
    if (template) {
      const re = /window\.__VP_HASH_MAP__=JSON\.parse\(("(?:\\.|[^"\\])*")\)/
      if (!re.test(template)) throw new Error('metadata chunk has no __VP_HASH_MAP__')
      const merged = template.replace(
        re,
        () => `window.__VP_HASH_MAP__=JSON.parse(${JSON.stringify(JSON.stringify(hashmap))})`
      )
      for (const rel of state.metadataFiles) {
        fs.writeFileSync(path.join(state.finalOut, rel), merged)
      }
    }
  }

  mergeSitemaps(shardDirs, state.finalOut, log)

  // 1.6.x has no metadata chunk: the map is inlined in every page.
  const hashmapJson = JSON.stringify(hashmap)
  let inlineRewritten = 0
  for (const rel of state.seen) {
    if (!rel.endsWith('.html')) continue
    const file = path.join(state.finalOut, rel)
    try {
      const html = fs.readFileSync(file, 'utf8')
      const next = rewriteInlineHashMap(html, hashmapJson)
      if (next) {
        fs.writeFileSync(file, next)
        inlineRewritten++
      }
    } catch {}
  }

  log(
    `merged ${shardDirs.length} shards: ${state.seen.size} files, ${
      Object.keys(hashmap).length
    } page hashes, ${state.metadataFiles.length} metadata chunks, ${inlineRewritten} inline maps, skipped ${state.skipped} duplicate 404`
  )
  return { files: state.seen.size, pages: Object.keys(hashmap).length }
}

/** Synchronous merge kept for callers that do not render concurrently. */
export async function mergeShards(shardDirs, finalOut, log = console.log) {
  const state = createMergeState(finalOut)
  shardDirs.forEach((dir, i) => mergeShardPartial(dir, state, i))
  return await finalizeMerge(shardDirs, state, log)
}
