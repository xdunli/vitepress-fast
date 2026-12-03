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
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}

export function createServer(root, options = {}) {
  const base = path.resolve(root)
  const prefix = (options.base || '/').replace(/\/+$/, '')

  const send = (res, file, status = 200) => {
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
    res.writeHead(status, {
      'content-type': type,
      'cache-control': 'no-store'
    })
    const stream = fs.createReadStream(file)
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
    let urlPath
    try {
      urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
    } catch {
      res.writeHead(400).end('bad request')
      return
    }
    // Only strip a real path segment: `/docs` must not clip `/documents/x`.
    if (prefix && (urlPath === prefix || urlPath.startsWith(prefix + '/'))) {
      urlPath = urlPath.slice(prefix.length) || '/'
    }
    if (urlPath.includes('\0')) {
      res.writeHead(400).end('bad request')
      return
    }

    const rel = urlPath.replace(/^\/+/, '')
    const candidate = path.resolve(base, rel)
    if (candidate !== base && !candidate.startsWith(base + path.sep)) {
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
          send(res, file)
          return
        }
        if (stat.isDirectory()) {
          const index = path.join(file, 'index.html')
          if (fs.existsSync(index)) {
            send(res, index)
            return
          }
        }
      } catch {}
    }

    const notFound = path.join(base, '404.html')
    if (fs.existsSync(notFound)) send(res, notFound, 404)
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
