import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { searchSourceFingerprint } from '../lib/search-fingerprint.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-search-fp-'))
  const docs = path.join(root, 'docs')
  const configDir = path.join(docs, '.vitepress')
  fs.mkdirSync(path.join(configDir, 'theme'), { recursive: true })
  fs.writeFileSync(path.join(docs, 'index.md'), '# home\n')
  fs.writeFileSync(path.join(configDir, 'config.mts'), 'export default {}')
  fs.writeFileSync(path.join(configDir, 'theme', 'index.ts'), 'export default 1')
  return { docs, configPath: path.join(configDir, 'config.mts') }
}

const cfgOf = (f) => ({
  srcDir: f.docs,
  configPath: f.configPath,
  site: {},
  cleanUrls: false,
  rewrites: null,
  markdown: {}
})

test('markdown and theme changes both invalidate the index fingerprint', async () => {
  const f = fixture()
  const base = await searchSourceFingerprint(cfgOf(f))
  fs.appendFileSync(path.join(f.docs, 'index.md'), 'more\n')
  const afterDoc = await searchSourceFingerprint(cfgOf(f))
  assert.notEqual(afterDoc, base)
  fs.appendFileSync(path.join(f.docs, '.vitepress', 'theme', 'index.ts'), '\n// theme\n')
  assert.notEqual(await searchSourceFingerprint(cfgOf(f)), afterDoc)
})

test('search and cleanUrls options are part of the fingerprint', async () => {
  const f = fixture()
  const base = await searchSourceFingerprint(cfgOf(f))
  const cfg = cfgOf(f)
  cfg.cleanUrls = true
  assert.notEqual(await searchSourceFingerprint(cfg), base)
})

test('plugin-injected shikiSetup does not churn the fingerprint', async () => {
  const f = fixture()
  const base = await searchSourceFingerprint(cfgOf(f))
  const cfg = cfgOf(f)
  cfg.markdown = { shikiSetup: () => {} }
  assert.equal(await searchSourceFingerprint(cfg), base)
})

test('configDeps outside .vitepress invalidate the fingerprint', async () => {
  const f = fixture()
  const external = path.join(path.dirname(f.docs), 'shared-theme.ts')
  fs.writeFileSync(external, 'export default 1')
  const cfg = cfgOf(f)
  cfg.configDeps = [external]
  const before = await searchSourceFingerprint(cfg)
  fs.appendFileSync(external, '\nexport const x = 2')
  assert.notEqual(await searchSourceFingerprint(cfg), before)
})
