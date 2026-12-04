import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { linkTree } from './link-tree.mjs'

const SNAPSHOT_VERSION = 1

// Snapshot saving replaces the whole directory. Two builds writing it at the
// same time can interleave cpSync and leave a snapshot with a mix of pages;
// a sibling lock file serialises them. The lock is short-lived (only the copy
// and meta write), so a generous stale timeout is safe after a crash.
const SNAPSHOT_LOCK_TTL = 10 * 60 * 1000

function snapshotLockPath(snapshotDir) {
  return `${path.resolve(snapshotDir)}.lock`
}

function acquireSnapshotLock(snapshotDir) {
  const lock = snapshotLockPath(snapshotDir)
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lock, 'wx')
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      } catch (err) {
        try {
          fs.rmSync(lock, { force: true })
        } catch {}
        throw err
      } finally {
        fs.closeSync(fd)
      }
      return lock
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > SNAPSHOT_LOCK_TTL) {
          fs.rmSync(lock, { force: true })
          continue
        }
      } catch (statErr) {
        // The owner released the lock between our open and stat; retry instead
        // of reporting a lock that no longer exists.
        if (statErr?.code === 'ENOENT') continue
      }
      throw new Error(`snapshot is locked by another build: ${lock}`)
    }
  }
  throw new Error(`snapshot is locked by another build: ${lock}`)
}

function releaseSnapshotLock(lock) {
  if (!lock) return
  try {
    fs.rmSync(lock, { force: true })
  } catch {}
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function pathInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isFilesystemRoot(dir) {
  const abs = path.resolve(dir)
  return path.parse(abs).root === abs
}

/**
 * Fingerprint every input that can affect the rendered site. If any tracked
 * or untracked (non-ignored) source file changes, the snapshot is discarded
 * and a real build runs.
 */
export async function computeSnapshotFingerprint(repoRoot, srcDir, extra = [], configDir = '', configDeps = []) {
  let files = []
  try {
    const out = execFileSync(
      'git',
      ['ls-files', '-co', '--exclude-standard', '-z'],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    )
    files = out.split('\0').filter(Boolean)
  } catch {
    // fall back to walking the docs tree below
  }
  if (!files.length) {
    const walk = (dir, rel = '') => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (
          e.name === 'node_modules' ||
          e.name === 'dist' ||
          e.name === 'cache' ||
          e.name === '.temp' ||
          e.name === '.git'
        ) continue
        const p = path.join(dir, e.name)
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) walk(p, r)
        else files.push(r)
      }
    }
    walk(repoRoot)
  }
  const docsRel = path.relative(repoRoot, srcDir).replace(/\\/g, '/')
  const configRel = configDir ? path.relative(repoRoot, configDir).replace(/\\/g, '/') : ''
  const h = createHash('sha256')
  h.update(`snapshot-v${SNAPSHOT_VERSION}\0`)
  for (const extraPart of extra) h.update(String(extraPart)).update('\0')
  const relevant = files
    .filter((f) => {
      const s = f.replace(/\\/g, '/')
      const inDocs = !docsRel || s === docsRel || s.startsWith(`${docsRel}/`)
      // Theme and component files live in `.vitepress/`, which may sit outside
      // a custom `srcDir`; include the config directory explicitly instead of
      // hard-coding one repository's layout.
      const inConfig = !!configRel && (s === configRel || s.startsWith(`${configRel}/`))
      if (!inDocs && !inConfig) return false
      if (s.includes('/.vitepress/dist/') || s.includes('/.vitepress/cache/') || s.includes('/.vitepress/.temp/')) return false
      return true
    })
    .sort()
  // Read all source files in parallel; hash sequentially for determinism.
  const absPaths = relevant.map((rel) => path.join(repoRoot, rel))
  const contents = await Promise.all(absPaths.map((p) => fs.promises.readFile(p).catch(() => null)))
  for (let i = 0; i < relevant.length; i++) {
    if (contents[i] === null) continue
    h.update(relevant[i]).update('\0').update(String(contents[i].length)).update('\0')
    h.update(sha256(contents[i])).update('\0')
  }
  for (const f of ['package.json', 'package-lock.json']) {
    try {
      h.update(f).update('\0').update(sha256(await fs.promises.readFile(path.join(repoRoot, f)))).update('\0')
    } catch {}
  }
  // Config can import a theme/data module from outside `srcDir` and
  // `.vitepress` (for example a shared monorepo package). VitePress reports
  // those imports in configDeps; include them so a snapshot cannot survive a
  // change to a file Git would otherwise filter out of the docs tree.
  const deps = [...new Set((configDeps || []).map((dep) => path.resolve(dep)))]
    .filter((dep) => {
      if (dep === srcDir || dep.startsWith(srcDir + path.sep)) return false
      if (configDir && (dep === configDir || dep.startsWith(configDir + path.sep))) return false
      if (/[\\/]node_modules[\\/]/.test(dep)) return false
      return /\.(?:[cm]?[jt]sx?|json|vue|css|scss|sass|less|styl|md)$/i.test(dep)
    })
    .sort()
  for (const dep of deps) {
    try {
      const contents = await fs.promises.readFile(dep)
      h.update(path.relative(repoRoot, dep).replace(/\\/g, '/')).update('\0')
      h.update(sha256(contents)).update('\0')
    } catch {}
  }
  return h.digest('hex')
}

export function readSnapshotMeta(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
  } catch {
    return null
  }
}

export function isSnapshotValid(dir, fingerprint) {
  const meta = readSnapshotMeta(dir)
  return !!(
    meta &&
    meta.version === SNAPSHOT_VERSION &&
    meta.fingerprint === fingerprint &&
    fs.existsSync(path.join(dir, 'dist'))
  )
}

async function rewriteBuildTime(dir, from, to, depth = 0) {
  if (depth > 8) return
  const targets = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.html') || /^metadata\.[a-f0-9]{8}\.js$/.test(e.name)) {
        targets.push(p)
      }
    }
  }
  walk(dir)
  await Promise.all(
    targets.map(async (p) => {
      try {
        const s = await fs.promises.readFile(p, 'utf8')
        if (s.includes(from)) {
          // A page can mention the build-time string in prose or a code block.
          // Restrict HTML rewrites to the theme footer so restoring a snapshot
          // does not change user content. Metadata chunks are rewritten whole.
          const next = p.endsWith('.html')
            ? s.replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/g, (footer) =>
                footer.split(from).join(to)
              )
            : s.replaceAll(from, to)
          if (next === s) return
          // The dist files are hard links into the snapshot. Write the new
          // body to a temporary file first, then unlink the hard link and
          // rename it into place. A failed write therefore leaves the page in
          // place instead of deleting it from the restored output.
          const tmp = `${p}.${process.pid}.tmp`
          try {
            await fs.promises.writeFile(tmp, next)
            fs.rmSync(p, { force: true })
            await fs.promises.rename(tmp, p)
          } catch (err) {
            try {
              fs.rmSync(tmp, { force: true })
            } catch {}
            throw err
          }
        }
      } catch {}
    })
  )
}

export async function restoreSnapshot(snapshotDir, outDir, currentBuildTime) {
  if (isFilesystemRoot(outDir)) {
    throw new Error(`refusing to restore a snapshot over a filesystem root: ${outDir}`)
  }
  const lock = acquireSnapshotLock(snapshotDir)
  try {
    return await restoreSnapshotLocked(snapshotDir, outDir, currentBuildTime)
  } finally {
    releaseSnapshotLock(lock)
  }
}

async function restoreSnapshotLocked(snapshotDir, outDir, currentBuildTime) {
  const snapAbs = path.resolve(snapshotDir)
  const outAbs = path.resolve(outDir)
  if (pathInside(snapAbs, outAbs) || pathInside(outAbs, snapAbs)) {
    throw new Error(`refusing to restore a snapshot into an overlapping output: ${outDir}`)
  }
  const meta = readSnapshotMeta(snapshotDir)
  if (!meta) throw new Error('snapshot meta missing')
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  // Hard links instead of a full copy: a large dist is hundreds of megabytes
  // and restore is meant to be the fast path. Files are unlinked before Build
  // Time is rewritten, so the snapshot itself stays immutable.
  linkTree(path.join(snapshotDir, 'dist'), outDir)
  if (meta.buildTime && currentBuildTime && meta.buildTime !== currentBuildTime) {
    await rewriteBuildTime(outDir, meta.buildTime, currentBuildTime)
  }
  return meta
}

export function detectBuildTime(outDir) {
  try {
    const walk = (dir, depth = 0) => {
      if (depth > 4) return null
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) {
          const found = walk(p, depth + 1)
          if (found) return found
        } else if (e.name.endsWith('.html')) {
          const m = /<footer\b[^>]*>[\s\S]*?Build Time ([^<]+)/.exec(
            fs.readFileSync(p, 'utf8')
          )
          if (m) return m[1].trim()
        }
      }
      return null
    }
    return walk(outDir)
  } catch {
    return null
  }
}

export function saveSnapshot(snapshotDir, outDir, fingerprint, buildTime) {
  if (isFilesystemRoot(snapshotDir)) {
    throw new Error(`refusing to replace a filesystem root with a snapshot: ${snapshotDir}`)
  }
  const lock = acquireSnapshotLock(snapshotDir)
  try {
    return saveSnapshotLocked(snapshotDir, outDir, fingerprint, buildTime)
  } finally {
    releaseSnapshotLock(lock)
  }
}

function saveSnapshotLocked(snapshotDir, outDir, fingerprint, buildTime) {
  const actualBuildTime = detectBuildTime(outDir) || buildTime
  // Copying a dist into itself (or deleting a snapshot that contains the
  // output) would recurse until the disk fills. Reject overlapping paths.
  const snapAbs = path.resolve(snapshotDir)
  const outAbs = path.resolve(outDir)
  if (pathInside(snapAbs, outAbs) || pathInside(outAbs, snapAbs)) {
    throw new Error(`refusing to save a snapshot inside its own output: ${snapshotDir}`)
  }
  // A mistyped --snapshot-dir must not wipe an arbitrary project directory.
  // An existing snapshot always has a valid meta.json; an empty directory is
  // also fine for a first save. Anything else is left untouched.
  if (fs.existsSync(snapshotDir)) {
    const stat = fs.statSync(snapshotDir)
    if (!stat.isDirectory()) {
      throw new Error(`refusing to replace non-directory snapshot path: ${snapshotDir}`)
    }
    if (fs.readdirSync(snapshotDir).length > 0) {
      const meta = readSnapshotMeta(snapshotDir)
      if (!meta || meta.version !== SNAPSHOT_VERSION) {
        throw new Error(
          `refusing to replace a directory that is not a vitepress-fast snapshot: ${snapshotDir}`
        )
      }
    }
  }
  fs.rmSync(snapshotDir, { recursive: true, force: true })
  fs.mkdirSync(snapshotDir, { recursive: true })
  fs.cpSync(outDir, path.join(snapshotDir, 'dist'), { recursive: true, force: true })
  const metaTmp = path.join(snapshotDir, `meta.json.${process.pid}.tmp`)
  try {
    fs.writeFileSync(
      metaTmp,
      JSON.stringify(
        {
          version: SNAPSHOT_VERSION,
          fingerprint,
          buildTime: actualBuildTime,
          createdAt: new Date().toISOString()
        },
        null,
        2
      )
    )
    fs.renameSync(metaTmp, path.join(snapshotDir, 'meta.json'))
  } catch (err) {
    try {
      fs.rmSync(metaTmp, { force: true })
    } catch {}
    throw err
  }
}
