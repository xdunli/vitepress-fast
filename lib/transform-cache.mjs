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

export function saveTransformCache(file, fingerprint, entries) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const payload = JSON.stringify({
      version: CACHE_VERSION,
      fingerprint,
      entries: Object.fromEntries(entries)
    })
    // Level 6 is the throughput sweet spot for these cache parts: each
    // build writes one per worker, and the merged package cache is already
    // written at level 6 by shard-build.mjs. Level 9 only shaved a few KB.
    const gz = zlib.gzipSync(Buffer.from(payload), { level: 6 })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, gz)
    fs.renameSync(tmp, file)
    return { bytes: gz.length, entries: entries.size }
  } catch {
    return null
  }
}

export function stripClientScript(code) {
  const re = /<script\b[^>]*client\b[^>]*>([^]*?)<\/script>/
  return re.test(code)
    ? code.replace(re, (m) => `\n`.repeat(m.split('\n').length - 1))
    : code
}
