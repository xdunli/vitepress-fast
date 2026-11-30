import { execFileSync } from 'node:child_process'

let cache = null

/**
 * VitePress calls `git log -1 <basename>` once per page. On a 1,370-page site
 * that is over a thousand process spawns. Read the whole history once and
 * build a path -> last-commit-time map instead.
 */
export function getGitTimestampMap(repoRoot) {
  if (cache) return cache
  const map = new Map()
  try {
    const out = execFileSync(
      'git',
      ['log', '--format=%ct', '--name-only', '--no-renames', '--', '.'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 128 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    let current = null
    for (const raw of out.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line) continue
      if (/^\d+$/.test(line)) {
        current = Number(line)
        continue
      }
      if (current !== null && !map.has(line)) map.set(line, current)
    }
  } catch {
    // not a git repo / git missing: fall through to an empty map
  }
  cache = map
  return map
}

export function clearGitTimestampCache() {
  cache = null
}
