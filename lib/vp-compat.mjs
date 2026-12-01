// Small compatibility layer for running the same pipeline on VitePress 1.x
// and 2.x. The two versions differ in three places that matter here:
//
//   * VitePress 2 ships Vite 8 / Rolldown, so Rollup-only options such as
//     `output.manualChunks` and `rollupOptions.cache` are not usable.
//   * Its default highlighter is async, because MarkdownItAsync awaits the
//     `highlight` function.
//   * Vite/Rollup 4 style plugins use `{ handler }` objects instead of bare
//     functions for `load`, `transform`, `resolveId`, ...
//
// Everything else (pages, rewrites, outDir, hashmap.json, metadata chunks,
// `@localSearchIndex`) is unchanged, so the sharding logic is shared.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const cache = new Map()

function readPackage(dir, name) {
  let current = dir
  for (let i = 0; i < 8; i++) {
    const file = path.join(current, 'package.json')
    if (fs.existsSync(file)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (pkg.name === name) return pkg
      } catch {}
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** Version info for the `vitepress` the project actually resolves. */
export function vitepressInfo(cwd = process.cwd()) {
  const key = path.resolve(cwd)
  if (cache.has(key)) return cache.get(key)
  let version = '0.0.0'
  let dir = ''
  try {
    const require = createRequire(path.join(cwd, 'package.json'))
    const entry = require.resolve('vitepress')
    dir = path.dirname(entry)
    const pkg = readPackage(dir, 'vitepress')
    if (pkg?.version) version = pkg.version
  } catch {}
  const major = Number(String(version).split('.')[0]) || 1
  const info = { version, major, isV2: major >= 2 }
  cache.set(key, info)
  return info
}

/** True when the installed VitePress uses Vite 8 / Rolldown. */
export function usesRolldown(cwd = process.cwd()) {
  return vitepressInfo(cwd).isV2
}

/**
 * Call a Vite plugin hook regardless of whether the plugin uses the
 * function form (Rollup 3 / Vite 5) or the `{ handler }` object form
 * (Rollup 4 / Vite 6+, Rolldown).
 */
export async function callHook(plugin, name, ...args) {
  const hook = plugin?.[name]
  const fn = typeof hook === 'function' ? hook : hook?.handler
  if (typeof fn !== 'function') return undefined
  return fn.apply(plugin, args)
}

/** Wrap an existing plugin hook, preserving its shape. */
export function wrapHook(plugin, name, wrapper) {
  const hook = plugin?.[name]
  const fn = typeof hook === 'function' ? hook : hook?.handler
  if (typeof fn !== 'function') return false
  if (typeof hook === 'function') plugin[name] = wrapper(fn)
  else plugin[name] = { ...hook, handler: wrapper(fn) }
  return true
}

/** Await a value when it is a promise; useful for sync/async highlighters. */
export function isThenable(value) {
  return !!value && typeof value.then === 'function'
}
