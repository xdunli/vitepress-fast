import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const cli = path.join(here, '..', 'cli.mjs')
const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))

function run(args, cwd = path.join(here, '..')) {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd, timeout: 30000 }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr })
    })
  })
}

test('--help exits 0 and documents the main options', async () => {
  const r = await run(['--help'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /Usage/)
  assert.match(r.stdout, /--workers <n>/)
  assert.match(r.stdout, /vitepress-fast serve/)
})

test('-h is an alias for --help', async () => {
  const r = await run(['-h'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /Usage/)
})

test('--version prints the package version without loading VitePress', async () => {
  const r = await run(['--version'])
  assert.equal(r.code, 0)
  assert.equal(r.stdout.trim(), `vitepress-fast ${pkg.version}`)
})

test('an unknown option fails fast instead of starting a build', async () => {
  const r = await run(['--worker', '4'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /unknown option: --worker/)
})

test('a value option without a value is rejected', async () => {
  const r = await run(['--root'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /missing value for: --root/)
})

test('a non-numeric --limit is rejected', async () => {
  const r = await run(['--root', 'test/fixtures/site/docs', '--limit', 'abc'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /invalid --limit/)
})
