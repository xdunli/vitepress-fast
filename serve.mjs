#!/usr/bin/env node
// Minimal static file server for a built `dist/`.
//
// Zero dependencies on purpose: it is only here so you can look at a build
// (or two builds side by side) without installing anything.
//
//   vitepress-fast serve --dir docs/.vitepress/dist --port 4173

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// `encodeURI` deliberately leaves `?` and `#` alone, but they are ordinary
// characters in a decoded pathname. Encode them so a directory such as
// `guide#1` redirects to `/guide%231/` instead of a fragment.
function encodePathname(value) {
  return encodeURI(value).replace(/#/g, '%23').replace(/\?/g, '%3F')
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.webmanifest': 'application/manifest+json',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}

export function createServer(root, options = {}) {
  const base = path.resolve(root)
  if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
    throw new Error(`serve root is not a directory: ${base}`)
  }
  // Resolve the root once so every served file can be checked after symlinks.
  // A lexical check alone lets `dist/link -> /etc` expose the whole disk.
  let realBase = base
  try {
    realBase = fs.realpathSync(base)
  } catch {}
  const rawBase = String(options.base || '/').replace(/^\/+|\/+$/g, '')
  const prefix = rawBase ? `/${rawBase}` : ''

  const send = (req, res, file, status = 200) => {
    let stat
    try {
      stat = fs.statSync(file)
      const realFile = fs.realpathSync(file)
      if (!isInside(realBase, realFile)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
        return
      }
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }
    const size = stat.size
    const etag = `W/"${Math.floor(stat.mtimeMs).toString(16)}-${size.toString(16)}"`
    const lastModified = stat.mtime.toUTCString()
    const headers = {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': String(size),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      etag,
      'last-modified': lastModified
    }
    if (status === 200) {
      const ifNoneMatch = req.headers['if-none-match']
      if (ifNoneMatch) {
        const matches = ifNoneMatch
          .split(',')
          .map((tag) => tag.trim().replace(/^W\//, ''))
          .some((tag) => tag === '*' || tag === etag.replace(/^W\//, ''))
        if (matches) {
          res.writeHead(304, {
            etag,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'last-modified': lastModified
          }).end()
          return
        }
      } else {
        const since = Date.parse(req.headers['if-modified-since'] || '')
        if (Number.isFinite(since) && Math.floor(stat.mtimeMs / 1000) <= Math.floor(since / 1000)) {
          res.writeHead(304, {
            etag,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'last-modified': lastModified
          }).end()
          return
        }
      }
    }
    let start = 0
    let end = size - 1
    let code = status
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
    if (status === 200 && range) {
      if (range[1] === '' && range[2] === '') {
        // `bytes=-` has no first or last byte; do not treat Number('') as 0
        // and answer with a one-byte 206.
        res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
        return
      }
      if (range[1] === '' && range[2] !== '') {
        // Suffix range: the last N bytes.
        start = Math.max(0, size - Number(range[2]))
      } else {
        start = Number(range[1])
        if (range[2] !== '') end = Number(range[2])
      }
      end = Math.min(end, size - 1)
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
        return
      }
      code = 206
      headers['content-range'] = `bytes ${start}-${end}/${size}`
      headers['content-length'] = String(end - start + 1)
    }
    res.writeHead(code, headers)
    if (req.method === 'HEAD' || size === 0) {
      res.end()
      return
    }
    const stream = fs.createReadStream(file, { start, end })
    // The file can disappear between stat and open (e.g. a rebuild swaps the
    // dist). Without an error handler that emits an uncaught 'error' and
    // takes down the whole static server.
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
      } else {
        res.destroy()
      }
    })
    stream.pipe(res)
  }

  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
      res.end('method not allowed')
      return
    }
    let parsed
    try {
      parsed = new URL(req.url, 'http://localhost')
    } catch {
      res.writeHead(400).end('bad request')
      return
    }
    let urlPath
    try {
      urlPath = decodeURIComponent(parsed.pathname)
    } catch {
      res.writeHead(400).end('bad request')
      return
    }
    const rawPath = urlPath
    // Only strip a real path segment: `/docs` must not clip `/documents/x`.
    if (prefix && (urlPath === prefix || urlPath.startsWith(prefix + '/'))) {
      urlPath = urlPath.slice(prefix.length) || '/'
    }
    if (urlPath.includes('\0')) {
      res.writeHead(400).end('bad request')
      return
    }
    // The bare base path is a directory too. Redirect before trying files so
    // relative links in index.html resolve under `/base/`, not `/`.
    if (prefix && rawPath === prefix) {
      res.writeHead(301, { location: `${encodePathname(prefix)}/${parsed.search}` }).end()
      return
    }

    const rel = urlPath.replace(/^\/+/, '')
    const candidate = path.resolve(base, rel)
    if (candidate !== base && !isInside(base, candidate)) {
      res.writeHead(403).end('forbidden')
      return
    }

    const tryFiles = []
    if (urlPath.endsWith('/')) tryFiles.push(path.join(candidate, 'index.html'))
    else {
      tryFiles.push(candidate)
      if (!path.extname(candidate)) {
        tryFiles.push(`${candidate}.html`, path.join(candidate, 'index.html'))
      }
    }

    for (const file of tryFiles) {
      try {
        const stat = fs.statSync(file)
        if (stat.isFile()) {
          send(req, res, file)
          return
        }
        if (stat.isDirectory()) {
          const index = path.join(file, 'index.html')
          if (fs.existsSync(index)) {
            // Serve directory indexes with a trailing slash so relative links
            // and assets resolve the same way a real static host does.
            if (!urlPath.endsWith('/')) {
              const redirectPath = `${prefix}${urlPath === '/' ? '' : urlPath}/`
              res.writeHead(301, { location: `${encodePathname(redirectPath)}${parsed.search}` }).end()
              return
            }
            send(req, res, index)
            return
          }
        }
      } catch {}
    }

    const notFound = path.join(base, '404.html')
    if (fs.existsSync(notFound)) send(req, res, notFound, 404)
    else res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
  })
}

export function startServer(root, options = {}) {
  const port = Number(options.port || 4173)
  const host = options.host || '127.0.0.1'
  const server = createServer(root, options)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const actual = server.address().port
      console.log(`[vitepress-fast] serving ${path.resolve(root)}`)
      console.log(`[vitepress-fast] http://${host}:${actual}/`)
      resolve(server)
    })
  })
}
