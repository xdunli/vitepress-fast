import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { packageRoot, pluginTag, pluginVersion } from '../lib/version.mjs'

test('the reported version matches package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(pluginVersion(), pkg.version)
  assert.match(pluginVersion(), /^\d+\.\d+\.\d+/)
})

test('pluginTag is the fingerprint form', () => {
  assert.equal(pluginTag(), `vitepress-fast@${pluginVersion()}`)
})
