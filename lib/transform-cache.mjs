import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'

export const CACHE_VERSION = 1

export function hashKey(...parts) {
  const h = createHash('sha1')
  for (const part of parts) {
    h.update(String(part))
    h.update('\0')
  }
  return h.digest('hex')
}

export function loadTransformCache(file, fingerprint) {
  try {
    if (!fs.existsSync(file)) return { entries: new Map(), fingerprint, loaded: false }
    const raw = zlib.gunzipSync(fs.readFileSync(file))
    const data = JSON.parse(raw.toString('utf8'))
    if (data.version !== CACHE_VERSION || data.fingerprint !== fingerprint) {
      return { entries: new Map(), fingerprint, loaded: false }
    }
    return { entries: new Map(Object.entries(data.entries || {})), fingerprint, loaded: true }
  } catch {
    return { entries: new Map(), fingerprint, loaded: false }
  }
}

export function saveTransformCache(file, fingerprint, entries, maxEntries = 50000) {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let all = [...entries]
    // Insertion order is the LRU-ish order produced by the loader: oldest
    // entries first. Keep the newest tail when a very large site would
    // otherwise grow the cache without bound.
    if (Number.isFinite(maxEntries) && maxEntries > 0 && all.length > maxEntries) {
      all = all.slice(-maxEntries)
    }
    const payload = JSON.stringify({
      version: CACHE_VERSION,
      fingerprint,
      entries: Object.fromEntries(all)
    })
    // Level 6 is the throughput sweet spot for these cache parts: each
    // build writes one per worker, and the merged package cache is already
    // written at level 6 by shard-build.mjs. Level 9 only shaved a few KB.
    const gz = zlib.gzipSync(Buffer.from(payload), { level: 6 })
    fs.writeFileSync(tmp, gz)
    fs.renameSync(tmp, file)
    return { bytes: gz.length, entries: all.length }
  } catch {
    // A failed rename (for example, the target became a directory) must not
    // leave the compressed temp file behind for the next cache clean run.
    try {
      fs.rmSync(tmp, { force: true, recursive: true })
    } catch {}
    return null
  }
}

export function stripClientScript(code) {
  const re = /<script\b[^>]*client\b[^>]*>([^]*?)<\/script>/
  return re.test(code)
    ? code.replace(re, (m) => `\n`.repeat(m.split('\n').length - 1))
    : code
}
