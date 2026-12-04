import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { linkTree } from '../lib/link-tree.mjs'
import { detectBuildTime, restoreSnapshot, saveSnapshot } from '../lib/snapshot.mjs'

test('linkTree mirrors nested files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-link-'))
  const src = path.join(root, 'src')
  const dest = path.join(root, 'dest')
  fs.mkdirSync(path.join(src, 'a', 'b'), { recursive: true })
  fs.writeFileSync(path.join(src, 'one.txt'), '1')
  fs.writeFileSync(path.join(src, 'a', 'b', 'two.txt'), '2')
  const result = linkTree(src, dest)
  assert.equal(result.files, 2)
  assert.equal(fs.readFileSync(path.join(dest, 'a', 'b', 'two.txt'), 'utf8'), '2')
})

test('linkTree replaces a symlinked destination directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-link-symlink-'))
  const src = path.join(root, 'src')
  const dest = path.join(root, 'dest')
  const external = path.join(root, 'external')
  fs.mkdirSync(path.join(src, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(src, 'nested', 'file.txt'), 'x')
  fs.mkdirSync(dest, { recursive: true })
  fs.mkdirSync(external, { recursive: true })
  fs.symlinkSync(external, path.join(dest, 'nested'), 'junction')

  linkTree(src, dest)
  assert.equal(fs.readFileSync(path.join(dest, 'nested', 'file.txt'), 'utf8'), 'x')
  assert.equal(fs.existsSync(path.join(external, 'file.txt')), false)
})

test('linkTree replaces a destination directory with a source file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-link-dir-'))
  const src = path.join(root, 'src')
  const dest = path.join(root, 'dest')
  fs.mkdirSync(src, { recursive: true })
  fs.writeFileSync(path.join(src, 'file.txt'), 'x')
  fs.mkdirSync(path.join(dest, 'file.txt'), { recursive: true })
  fs.writeFileSync(path.join(dest, 'file.txt', 'stale.txt'), 'stale')

  linkTree(src, dest)
  assert.equal(fs.readFileSync(path.join(dest, 'file.txt'), 'utf8'), 'x')
})

test('detectBuildTime ignores build-time text outside the footer', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-detect-'))
  fs.writeFileSync(
    path.join(root, 'index.html'),
    '<body>Build Time prose</body><footer>Build Time real</footer>'
  )
  assert.equal(detectBuildTime(root), 'real')
})

test('snapshot restore rewrites build time without touching the snapshot', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-restore-'))
  const dist = path.join(root, 'dist')
  const snapshot = path.join(root, 'snapshot')
  const out = path.join(root, 'out')
  fs.mkdirSync(dist, { recursive: true })
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<body><code>old</code><footer>Build Time old</footer></body>'
  )

  saveSnapshot(snapshot, dist, 'fp', 'old')
  const meta = JSON.parse(fs.readFileSync(path.join(snapshot, 'meta.json'), 'utf8'))
  assert.equal(meta.buildTime, 'old')

  await restoreSnapshot(snapshot, out, 'new')
  const restored = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  assert.match(restored, /Build Time new/)
  assert.match(restored, /<code>old<\/code>/)
  assert.match(
    fs.readFileSync(path.join(snapshot, 'dist', 'index.html'), 'utf8'),
    /Build Time old/,
    'restore must not rewrite the snapshot through the hard link'
  )
})

test('snapshot save and restore refuse a filesystem root', async () => {
  const root = path.parse(process.cwd()).root
  assert.throws(() => saveSnapshot(root, path.join(os.tmpdir(), 'dist'), 'x', 'now'), /filesystem root/)
  await assert.rejects(
    restoreSnapshot(path.join(os.tmpdir(), 'missing-snapshot'), root, 'now'),
    /filesystem root/
  )
})

test('saveSnapshot refuses to overwrite a non-snapshot directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-snapshot-guard-'))
  const dist = path.join(root, 'dist')
  const snapshot = path.join(root, 'snapshot')
  fs.mkdirSync(dist, { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>')
  fs.mkdirSync(snapshot, { recursive: true })
  fs.writeFileSync(path.join(snapshot, 'important.txt'), 'keep me')
  assert.throws(() => saveSnapshot(snapshot, dist, 'fp', 'now'), /not a vitepress-fast snapshot/)
  assert.equal(fs.readFileSync(path.join(snapshot, 'important.txt'), 'utf8'), 'keep me')
})

test('saveSnapshot refuses a snapshot path that overlaps the output', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-snapshot-overlap-'))
  const dist = path.join(root, 'dist')
  fs.mkdirSync(dist, { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>')

  assert.throws(
    () => saveSnapshot(path.join(dist, 'snapshot'), dist, 'fp', 'now'),
    /inside its own output/
  )

  const snapshot = path.join(root, 'snapshot')
  const out = path.join(snapshot, 'out')
  fs.mkdirSync(out, { recursive: true })
  assert.throws(() => saveSnapshot(snapshot, out, 'fp', 'now'), /inside its own output/)
})

test('saveSnapshot refuses to write while another build holds the lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-snapshot-lock-'))
  const dist = path.join(root, 'dist')
  const snapshot = path.join(root, 'snapshot')
  fs.mkdirSync(dist, { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'), '<footer>Build Time now</footer>')
  fs.writeFileSync(`${snapshot}.lock`, 'held')
  assert.throws(() => saveSnapshot(snapshot, dist, 'fp', 'now'), /locked by another build/)
  await assert.rejects(restoreSnapshot(snapshot, dist, 'now'), /locked by another build/)
  assert.equal(fs.existsSync(snapshot), false)
  assert.equal(fs.existsSync(`${snapshot}.lock`), true)
})

test('saveSnapshot reclaims a stale lock left by a crashed build', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-snapshot-stale-lock-'))
  const dist = path.join(root, 'dist')
  const snapshot = path.join(root, 'snapshot')
  fs.mkdirSync(dist, { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'), '<html>stale</html>')
  fs.writeFileSync(`${snapshot}.lock`, JSON.stringify({ pid: 999999, at: 0 }))
  const old = new Date(Date.now() - 11 * 60 * 1000)
  fs.utimesSync(`${snapshot}.lock`, old, old)

  saveSnapshot(snapshot, dist, 'fp', 'now')
  assert.equal(fs.existsSync(path.join(snapshot, 'meta.json')), true)
  assert.equal(fs.existsSync(`${snapshot}.lock`), false)
})

test('restoreSnapshot refuses an output that would delete the snapshot', async () => {  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-restore-overlap-'))
  const dist = path.join(root, 'dist')
  const snapshot = path.join(root, 'snapshot')
  fs.mkdirSync(dist, { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'), '<footer>Build Time old</footer>')
  saveSnapshot(snapshot, dist, 'fp', 'old')

  await assert.rejects(restoreSnapshot(snapshot, snapshot, 'new'), /overlapping output/)
  assert.equal(fs.existsSync(path.join(snapshot, 'meta.json')), true)
  assert.equal(fs.existsSync(path.join(snapshot, 'dist', 'index.html')), true)

  await assert.rejects(
    restoreSnapshot(snapshot, path.join(snapshot, 'out'), 'new'),
    /overlapping output/
  )
  assert.equal(fs.existsSync(path.join(snapshot, 'dist', 'index.html')), true)
})
