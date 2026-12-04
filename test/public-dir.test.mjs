import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { linkPublicDir } from '../index.mjs'

test('public files are linked even when the destination does not exist yet', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-'))
  const src = path.join(root, 'public')
  const dest = path.join(root, 'dist')
  fs.mkdirSync(path.join(src, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(src, 'robots.txt'), 'User-agent: *\n')
  fs.writeFileSync(path.join(src, 'nested', 'one.txt'), 'one')

  const result = await linkPublicDir(src, dest)

  assert.equal(result.linked + result.copied, 2)
  assert.equal(fs.readFileSync(path.join(dest, 'robots.txt'), 'utf8'), 'User-agent: *\n')
  assert.equal(fs.readFileSync(path.join(dest, 'nested', 'one.txt'), 'utf8'), 'one')
})

test('a missing public directory is a no-op and does not create the destination', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-empty-'))
  const result = await linkPublicDir(path.join(root, 'missing'), path.join(root, 'dist'))
  assert.deepEqual(result, { linked: 0, copied: 0 })
  assert.equal(fs.existsSync(path.join(root, 'dist')), false)
})

test('a stale destination directory is replaced by a public file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-stale-'))
  const src = path.join(root, 'public')
  const dest = path.join(root, 'dist')
  fs.mkdirSync(src, { recursive: true })
  fs.mkdirSync(path.join(dest, 'robots.txt'), { recursive: true })
  fs.writeFileSync(path.join(dest, 'robots.txt', 'stale.txt'), 'stale')
  fs.writeFileSync(path.join(src, 'robots.txt'), 'fresh')

  const result = await linkPublicDir(src, dest)

  assert.equal(result.linked + result.copied, 1)
  assert.equal(fs.readFileSync(path.join(dest, 'robots.txt'), 'utf8'), 'fresh')
})

test('a stale destination file is replaced by a public directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-stale-dir-'))
  const src = path.join(root, 'public')
  const dest = path.join(root, 'dist')
  fs.mkdirSync(path.join(src, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(src, 'nested', 'one.txt'), 'one')
  fs.mkdirSync(dest, { recursive: true })
  fs.writeFileSync(path.join(dest, 'nested'), 'stale')

  const result = await linkPublicDir(src, dest)

  assert.equal(result.linked + result.copied, 1)
  assert.equal(fs.readFileSync(path.join(dest, 'nested', 'one.txt'), 'utf8'), 'one')
})

test('a symlinked destination directory is replaced instead of followed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-symlink-'))
  const src = path.join(root, 'public')
  const dest = path.join(root, 'dist')
  const external = path.join(root, 'external')
  fs.mkdirSync(path.join(src, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(src, 'nested', 'file.txt'), 'public')
  fs.mkdirSync(dest, { recursive: true })
  fs.mkdirSync(external, { recursive: true })
  fs.symlinkSync(external, path.join(dest, 'nested'), 'junction')

  const result = await linkPublicDir(src, dest)
  assert.equal(result.linked + result.copied, 1)
  assert.equal(fs.readFileSync(path.join(dest, 'nested', 'file.txt'), 'utf8'), 'public')
  assert.equal(fs.existsSync(path.join(external, 'file.txt')), false)
})

test('linkPublicDir refuses to write into the public tree itself', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-overlap-'))
  const src = path.join(root, 'public')
  fs.mkdirSync(src, { recursive: true })
  fs.writeFileSync(path.join(src, 'robots.txt'), 'keep')

  await assert.rejects(linkPublicDir(src, src), /overlapping output/)
  await assert.rejects(linkPublicDir(src, path.join(src, 'dist')), /overlapping output/)
  assert.equal(fs.readFileSync(path.join(src, 'robots.txt'), 'utf8'), 'keep')
})
