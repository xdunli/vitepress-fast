import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { computeSnapshotFingerprint } from '../lib/snapshot.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-snap-'))
  const docs = path.join(root, 'docs')
  const config = path.join(docs, '.vitepress')
  fs.mkdirSync(path.join(config, 'theme'), { recursive: true })
  fs.writeFileSync(path.join(docs, 'index.md'), '# home')
  fs.writeFileSync(path.join(config, 'config.mts'), 'export default {}')
  fs.writeFileSync(path.join(config, 'theme', 'index.ts'), 'export default 1')
  fs.mkdirSync(path.join(root, 'integrations'), { recursive: true })
  fs.writeFileSync(path.join(root, 'integrations', 'other.ts'), 'x')
  return { root, docs, config }
}

test('docs and theme files are part of the fingerprint', async () => {
  const f = fixture()
  const fp = () => computeSnapshotFingerprint(f.root, f.docs, ['v1'], f.config)
  const base = await fp()
  fs.appendFileSync(path.join(f.docs, 'index.md'), '\nmore')
  const afterDoc = await fp()
  assert.notEqual(afterDoc, base)
  fs.appendFileSync(path.join(f.config, 'theme', 'index.ts'), '\n// theme')
  assert.notEqual(await fp(), afterDoc)
})

test('files outside the docs and config directories do not matter by default', async () => {
  const f = fixture()
  const base = await computeSnapshotFingerprint(f.root, f.docs, ['v1'], f.config)
  fs.writeFileSync(path.join(f.root, 'integrations', 'other.ts'), 'changed')
  assert.equal(await computeSnapshotFingerprint(f.root, f.docs, ['v1'], f.config), base)
})

test('configDeps outside the config directory invalidate the snapshot', async () => {
  const f = fixture()
  const dep = path.join(f.root, 'integrations', 'other.ts')
  const args = [f.root, f.docs, ['v1'], f.config, [dep]]
  const base = await computeSnapshotFingerprint(...args)
  fs.appendFileSync(dep, '\n// changed')
  assert.notEqual(await computeSnapshotFingerprint(...args), base)
})

test('extra inputs (plugin version) invalidate the snapshot', async () => {
  const f = fixture()
  const a = await computeSnapshotFingerprint(f.root, f.docs, ['v1'], f.config)
  const b = await computeSnapshotFingerprint(f.root, f.docs, ['v2'], f.config)
  assert.notEqual(a, b)
})

test('a site whose srcDir is the repository root still hashes pages', async () => {
  const f = fixture()
  const base = await computeSnapshotFingerprint(f.root, f.root, ['v1'], '')
  fs.appendFileSync(path.join(f.docs, 'index.md'), '\nmore')
  assert.notEqual(await computeSnapshotFingerprint(f.root, f.root, ['v1'], ''), base)
})
