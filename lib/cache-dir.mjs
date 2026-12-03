// Where build caches live.
//
// Older versions wrote every cache into the installed package directory
// (`node_modules/vitepress-fast/cache`). That breaks on read-only installs
// (pnpm store, Nix, some CI images) and makes `npm ci` throw the cache away.
// The default is now the npm-conventional `node_modules/.cache/vitepress-fast`;
// `VITEPRESS_FAST_CACHE_DIR` overrides it and the old location is still read
// once so upgrading does not invalidate a warm cache.

import fs from 'node:fs'
import path from 'node:path'
import { packageRoot } from './version.mjs'

export const CACHE_DIR_NAME = 'vitepress-fast'
export const LEGACY_CACHE_DIR = path.join(packageRoot, 'cache')

export function cacheDirFor(cwd = process.cwd(), env = process.env) {
  const explicit = env.VITEPRESS_FAST_CACHE_DIR
  if (explicit) return path.resolve(cwd, explicit)
  return path.join(cwd, 'node_modules', '.cache', CACHE_DIR_NAME)
}

/** Path this run should write to (the directory may not exist yet). */
export function cacheWritePath(cwd, name, env = process.env) {
  return path.join(cacheDirFor(cwd, env), name)
}

/**
 * Path to read from: the current location when present, otherwise the legacy
 * package-local file, otherwise the path a future write would create.
 */
export function cacheReadPath(cwd, name, env = process.env, legacyDir = LEGACY_CACHE_DIR) {
  const current = cacheWritePath(cwd, name, env)
  if (fs.existsSync(current)) return current
  const legacy = path.join(legacyDir, name)
  return fs.existsSync(legacy) ? legacy : current
}
