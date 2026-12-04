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
    '<a href="/guide/one.html">one</a><a href="https://example.com">x</a><a href="#top">top</a><a href="mailto:a@b.c">mail</a><a href=\'/guide/one.html\'>single</a>'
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
  assert.equal(checkLinks(root, { base: 'docs' }).broken.length, 0)
  assert.equal(checkLinks(root, { base: 'docs/' }).broken.length, 0)
})

test('a bare base URL maps to the site root and duplicate slashes are normalized', () => {
  const root = site('<a href="/docs">home</a><a href="/docs//guide/one.html">one</a>')
  assert.deepEqual(checkLinks(root, { base: '/docs/' }).broken, [])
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

test('anchor checking validates cross-page and same-page fragments', () => {
  const root = site(
    '<a href="/guide/one.html#section">section</a><a href="#local">local</a><a href="#nope">bad</a>'
  )
  fs.writeFileSync(
    path.join(root, 'guide', 'one.html'),
    '<h2 id="section">section</h2><a href="../">up</a>'
  )
  fs.writeFileSync(path.join(root, 'index.html'), `${fs.readFileSync(path.join(root, 'index.html'), 'utf8')}<div id="local"></div>`)
  const result = checkLinks(root, { checkAnchors: true })
  assert.equal(result.anchorsChecked, 3)
  assert.equal(result.anchorsBroken, 1)
  assert.equal(result.broken.length, 1)
  assert.equal(result.broken[0].fragment, 'nope')
})

test('anchor checking keeps encoded question and hash characters in fragments', () => {
  const root = site('<a href="/guide/one.html#a%23b">hash</a>')
  fs.writeFileSync(
    path.join(root, 'guide', 'one.html'),
    '<h2 id="a&#35;b">hash</h2><a href="../">up</a>'
  )
  const result = checkLinks(root, { checkAnchors: true })
  assert.equal(result.anchorsBroken, 0)
})

test('anchor checking ignores fragments on non-HTML files', () => {
  const root = site('<a href="/guide/file.pdf#page=2">pdf</a>')
  fs.writeFileSync(path.join(root, 'guide', 'file.pdf'), '%PDF')
  const result = checkLinks(root, { checkAnchors: true })
  assert.equal(result.anchorsBroken, 0)
  assert.equal(result.broken.length, 0)
})

test('anchor checking decodes URL-encoded and HTML-escaped ids', () => {
  const root = site('<a href="/guide/one.html#hello%20world">space</a><a href="/guide/one.html#a&amp;b">amp</a>')
  fs.writeFileSync(
    path.join(root, 'guide', 'one.html'),
    '<h2 id="hello&#x20;world">hello</h2><h2 id="a&#38;b">amp</h2><a href="../">up</a>'
  )
  const result = checkLinks(root, { checkAnchors: true })
  assert.equal(result.anchorsBroken, 0)
})

test('HTML entities can encode the query, fragment and scheme separators', () => {
  const root = site(
    '<a href="/guide/one.html&#35;section">section</a><a href="/guide/one.html&#63;x=1">query</a><a href="&#x68;ttps://example.com">external</a>'
  )
  fs.writeFileSync(
    path.join(root, 'guide', 'one.html'),
    '<h2 id="section">section</h2><a href="../">up</a>'
  )
  const result = checkLinks(root, { checkAnchors: true })
  assert.equal(result.anchorsChecked, 1)
  assert.deepEqual(result.broken, [])
})

test('unquoted href attributes are checked too', () => {
  const root = site('<a href=/guide/one.html>one</a><a href=/guide/missing.html>bad</a>')
  const result = checkLinks(root)
  assert.ok(result.checked >= 2)
  assert.equal(result.broken.length, 1)
  assert.equal(result.broken[0].href, '/guide/missing.html')
})

test('unquoted anchor ids are matched', () => {
  const root = site('<a href="#unquoted">jump</a>')
  fs.appendFileSync(path.join(root, 'index.html'), '<h2 id=unquoted>section</h2>')
  const result = checkLinks(root, { checkAnchors: true })
  assert.equal(result.anchorsBroken, 0)
  assert.deepEqual(result.broken, [])
})
