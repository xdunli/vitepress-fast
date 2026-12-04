import assert from 'node:assert/strict'
import test from 'node:test'
import { applyToSiteConfig, vitepressFast } from '../index.mjs'

test('fast: false disables build-time shortcuts', () => {
  const opts = vitepressFast({ fast: false }).__vpFastOptions
  assert.equal(opts.fast, false)
  assert.equal(opts.fastChunks, false)
  assert.equal(opts.fastGit, false)
  assert.equal(opts.cacheTransforms, false)
  assert.equal(opts.shikiCache, false)
  assert.equal(opts.fastStatic, false)
  assert.equal(opts.stableChunks, false)
  assert.equal(opts.highlight, 'shiki')
  assert.equal(opts.treeshake, true)
})

test('fast: false still honors an explicit highlight mode and treeshake choice', () => {
  const opts = vitepressFast({ fast: false, highlight: 'hljs', treeshake: false }).__vpFastOptions
  assert.equal(opts.highlight, 'hljs')
  assert.equal(opts.fastHighlight, true)
  assert.equal(opts.treeshake, false)
  assert.equal(opts.cacheTransforms, false)
})

test('applyToSiteConfig keeps explicit output choices under fast: false', () => {
  const cfg = { vite: { plugins: [] }, markdown: {} }
  applyToSiteConfig(cfg, {
    fast: false,
    highlight: 'none',
    concurrency: 3,
    treeshake: false
  })
  const plugin = cfg.vite.plugins.find((item) => item?.name === 'vitepress-fast')
  assert.equal(typeof cfg.markdown.highlight, 'function')
  assert.equal(cfg.buildConcurrency, 3)
  assert.equal(plugin.__vpFastOptions.fast, false)
  assert.equal(plugin.__vpFastOptions.highlight, 'none')
  assert.equal(plugin.__vpFastOptions.treeshake, false)
})
