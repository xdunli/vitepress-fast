import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { computeHtmlFingerprint } from '../lib/html-fingerprint.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-html-fp-'))
  const cfgDir = path.join(root, 'docs', '.vitepress')
  fs.mkdirSync(path.join(cfgDir, 'theme'), { recursive: true })
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"site"}')
  fs.writeFileSync(path.join(root, 'plugin-package.json'), '{"version":"0.0.0"}')
  fs.writeFileSync(path.join(cfgDir, 'config.mts'), 'export default {}')
  fs.writeFileSync(path.join(cfgDir, 'theme', 'index.ts'), 'export default {}')
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  const cfg = {
    srcDir: path.join(root, 'docs'),
    configPath: path.join(cfgDir, 'config.mts'),
    site: { base: '/' },
    cleanUrls: false
  }
  return { root, cfgDir, cfg }
}

const vp = { version: '1.6.4' }

test('configuration fingerprint is stable and reacts to theme/config changes', async () => {
  const { root, cfgDir, cfg } = fixture()
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-plugin-'))
  fs.writeFileSync(path.join(pluginRoot, 'package.json'), '{"version":"0.3.0"}')
  const args = { cwd: root, pluginRoot, cfg, vp, highlight: 'shiki', treeshake: true }
  const first = await computeHtmlFingerprint(args)
  assert.equal(await computeHtmlFingerprint(args), first)

  fs.writeFileSync(path.join(cfgDir, 'theme', 'index.ts'), 'export default { theme: 1 }')
  const themed = await computeHtmlFingerprint(args)
  assert.notEqual(themed, first)

  fs.writeFileSync(path.join(cfgDir, 'config.mts'), 'export default { title: "x" }')
  assert.notEqual(await computeHtmlFingerprint(args), themed)
})

test('public assets do not invalidate rendered HTML', async () => {
  const { root, cfgDir, cfg } = fixture()
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-plugin-'))
  fs.writeFileSync(path.join(pluginRoot, 'package.json'), '{"version":"0.3.0"}')
  const args = { cwd: root, pluginRoot, cfg, vp, highlight: 'shiki', treeshake: true }
  const first = await computeHtmlFingerprint(args)
  fs.mkdirSync(path.join(cfgDir, 'public'), { recursive: true })
  fs.writeFileSync(path.join(cfgDir, 'public', 'robots.txt'), 'User-agent: *\n')
  assert.equal(await computeHtmlFingerprint(args), first)
})

test('local components outside .vitepress invalidate rendered HTML', async () => {
  const { root, cfg } = fixture()
  fs.mkdirSync(path.join(root, 'docs', 'components'), { recursive: true })
  fs.writeFileSync(path.join(root, 'docs', 'components', 'Widget.vue'), '<template>one</template>')
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-plugin-'))
  fs.writeFileSync(path.join(pluginRoot, 'package.json'), '{"version":"0.3.0"}')
  const args = { cwd: root, pluginRoot, cfg, vp, highlight: 'shiki', treeshake: true }
  const first = await computeHtmlFingerprint(args)
  fs.writeFileSync(path.join(root, 'docs', 'components', 'Widget.vue'), '<template>two</template>')
  assert.notEqual(await computeHtmlFingerprint(args), first)
})

test('highlight mode and output-affecting config invalidate the fingerprint', async () => {
  const { root, cfg } = fixture()
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-plugin-'))
  fs.writeFileSync(path.join(pluginRoot, 'package.json'), '{"version":"0.3.0"}')
  const base = { cwd: root, pluginRoot, cfg, vp }
  const shiki = await computeHtmlFingerprint({ ...base, highlight: 'shiki', treeshake: true })
  const hljs = await computeHtmlFingerprint({ ...base, highlight: 'hljs', treeshake: true })
  assert.notEqual(shiki, hljs)
  const clean = await computeHtmlFingerprint({
    ...base,
    cfg: { ...cfg, cleanUrls: true },
    highlight: 'shiki',
    treeshake: true
  })
  assert.notEqual(shiki, clean)
  const noTree = await computeHtmlFingerprint({ ...base, highlight: 'shiki', treeshake: false })
  assert.notEqual(shiki, noTree)
})
