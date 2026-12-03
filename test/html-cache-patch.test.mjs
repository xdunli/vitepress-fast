import assert from 'node:assert/strict'
import test from 'node:test'
import { patchHtmlCacheSource } from '../lib/html-cache-patch.mjs'

test('html cache patch wraps renderPage without touching the original body', () => {
  const source = 'async function renderPage(...args) {\n  return args.length\n}\n'
  const patched = patchHtmlCacheSource(source)
  assert.match(patched, /async function __vpOriginalRenderPage\(\.\.\.args\)/)
  assert.match(patched, /async function renderPage\(\.\.\.args\)/)
  assert.match(patched, /config\.__vpFastHtmlCache/)
  assert.match(patched, /cache\.apply\(page, config/)
  assert.match(patched, /cache\.save\(page, config\)/)
  assert.match(patched, /await __vpOriginalRenderPage\(\.\.\.args\)/)
})

test('html cache patch refuses an unknown VitePress layout', () => {
  assert.throws(
    () => patchHtmlCacheSource('function renderPage() {}'),
    /renderPage layout changed/
  )
})
