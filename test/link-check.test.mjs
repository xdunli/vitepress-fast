import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { checkLinks } from '../lib/link-check.mjs'

function site(linksHtml) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-links-'))
  fs.mkdirSync(path.join(root, 'guide'), { recursive: true })
  fs.writeFileSync(path.join(root, 'index.html'), `<a href="/guide/">g</a>${linksHtml}`)
  fs.writeFileSync(path.join(root, 'guide', 'index.html'), '<a href="/">home</a>')
  fs.writeFileSync(path.join(root, 'guide', 'one.html'), '<a href="../">up</a>')
  return root
}

test('valid, external and anchor links are accepted', () => {
  const root = site(
    '<a href="/guide/one.html">one</a><a href="https://example.com">x</a><a href="#top">top</a><a href="mailto:a@b.c">mail</a>'
  )
  const result = checkLinks(root)
  assert.deepEqual(result.broken, [])
  assert.ok(result.checked >= 3)
})

test('a missing page is reported with the candidates that were tried', () => {
  const root = site('<a href="/guide/missing.html">missing</a>')
  const result = checkLinks(root)
  assert.equal(result.broken.length, 1)
  assert.equal(result.broken[0].href, '/guide/missing.html')
  assert.deepEqual(result.broken[0].tried, ['guide/missing.html'])
})

test('cleanUrls accepts extensionless links', () => {
  const root = site('<a href="/guide/one">one</a>')
  assert.equal(checkLinks(root, { cleanUrls: true }).broken.length, 0)
  assert.equal(checkLinks(root, { cleanUrls: false }).broken.length, 1)
})

test('base prefixes are stripped before resolving', () => {
  const root = site('<a href="/docs/guide/one.html">one</a>')
  assert.equal(checkLinks(root, { base: '/docs/' }).broken.length, 0)
})

test('relative links resolve against the page directory', () => {
  const root = site('')
  fs.writeFileSync(
    path.join(root, 'guide', 'one.html'),
    '<a href="index.html">guide index</a><a href="../index.html">home</a>'
  )
  assert.deepEqual(checkLinks(root).broken, [])
})

test('theme links outside <main> are ignored', () => {
  const root = site('')
  fs.writeFileSync(
    path.join(root, 'index.html'),
    '<nav><a href="/missing-locale/">switch</a></nav><main><a href="/guide/">ok</a></main>'
  )
  assert.deepEqual(checkLinks(root).broken, [])
  assert.equal(checkLinks(root, { contentOnly: false }).broken.length, 1)
})
