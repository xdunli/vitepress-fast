import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
export const packageRoot = path.dirname(packageFile)
let cached = null

/** The installed plugin version, read from package.json so releases cannot drift. */
export function pluginVersion() {
  if (cached !== null) return cached
  try {
    cached = JSON.parse(fs.readFileSync(packageFile, 'utf8')).version || ''
  } catch {
    cached = ''
  }
  return cached
}

/** Fingerprint tag tied to the installed plugin version. */
export function pluginTag() {
  return `vitepress-fast@${pluginVersion() || '0.0.0'}`
}
