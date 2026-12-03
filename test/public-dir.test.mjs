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

  assert.equal(result.copied, 0)
  assert.equal(result.linked, 2)
  assert.equal(fs.readFileSync(path.join(dest, 'robots.txt'), 'utf8'), 'User-agent: *\n')
  assert.equal(fs.readFileSync(path.join(dest, 'nested', 'one.txt'), 'utf8'), 'one')
})

test('a missing public directory is a no-op and does not create the destination', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-public-empty-'))
  const result = await linkPublicDir(path.join(root, 'missing'), path.join(root, 'dist'))
  assert.deepEqual(result, { linked: 0, copied: 0 })
  assert.equal(fs.existsSync(path.join(root, 'dist')), false)
})
