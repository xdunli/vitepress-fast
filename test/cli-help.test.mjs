import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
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

test('an empty --flag=value is rejected', async () => {
  const r = await run(['--root='])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /missing value for: --root/)
})

test('a positional argument is rejected instead of being ignored', async () => {
  const r = await run(['docs'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /unexpected argument: docs/)
})

test('serve has its own help and rejects unknown options', async () => {
  const help = await run(['serve', '--help'])
  assert.equal(help.code, 0)
  assert.match(help.stdout, /static preview server/)
  assert.doesNotMatch(help.stdout, /--workers <n>/)
  const bad = await run(['serve', '--wat'])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /unknown serve option: --wat/)
})

test('cache has its own help and rejects unknown actions', async () => {
  const help = await run(['cache', '--help'])
  assert.equal(help.code, 0)
  assert.match(help.stdout, /inspect or reset the build cache/)
  assert.match(help.stdout, /cache clean/)
  assert.match(help.stdout, /cache prune/)
  const bad = await run(['cache', 'destroy'])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /unknown cache command: destroy/)
})

test('a non-numeric --limit is rejected', async () => {
  const r = await run(['--root', 'test/fixtures/site/docs', '--limit', 'abc'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /invalid --limit/)
})

test('cache clean refuses a directory that is not a cache unless --force is given', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-clean-guard-'))
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep')
  const refused = await run(['cache', 'clean', '--cache-dir', dir])
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /refusing to clean/)
  assert.equal(fs.existsSync(path.join(dir, 'keep.txt')), true)
  const forced = await run(['cache', 'clean', '--cache-dir', dir, '--force'])
  assert.equal(forced.code, 0)
  assert.equal(fs.existsSync(dir), false)
})

test('cache clean refuses a path that is a file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-clean-file-'))
  const file = path.join(root, 'not-a-cache')
  fs.writeFileSync(file, 'keep')
  const r = await run(['cache', 'clean', '--cache-dir', file])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /not a cache directory/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep')
})

test('cache prune keeps the requested HTML generations', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-prune-'))
  fs.mkdirSync(path.join(root, 'html', '1111111111111111'), { recursive: true })
  fs.mkdirSync(path.join(root, 'html', '2222222222222222'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', '1111111111111111', 'a.html'), 'old')
  fs.writeFileSync(path.join(root, 'html', '2222222222222222', 'b.html'), 'new')
  const old = new Date('2020-01-01T00:00:00Z')
  const recent = new Date('2020-01-02T00:00:00Z')
  fs.utimesSync(path.join(root, 'html', '1111111111111111', 'a.html'), old, old)
  fs.utimesSync(path.join(root, 'html', '2222222222222222', 'b.html'), recent, recent)
  const r = await run(['cache', 'prune', '--cache-dir', root, '--html-keep', '1'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /pruned 1 HTML generation/)
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), false)
  assert.equal(fs.existsSync(path.join(root, 'html', '2222222222222222')), true)
})

test('cache prune refuses a directory that contains non-cache entries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-prune-guard-'))
  fs.mkdirSync(path.join(root, 'html', '1111111111111111'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', '1111111111111111', 'a.html'), 'old')
  fs.writeFileSync(path.join(root, 'keep.txt'), 'keep')
  const refused = await run(['cache', 'prune', '--cache-dir', root, '--html-keep', '0'])
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /refusing to prune/)
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), true)
  const forced = await run(['cache', 'prune', '--cache-dir', root, '--html-keep', '0', '--force'])
  assert.equal(forced.code, 0)
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), false)
  assert.equal(fs.existsSync(path.join(root, 'keep.txt')), true)
})

test('cache prune --dry-run reports without deleting', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vpf-prune-dry-'))
  fs.mkdirSync(path.join(root, 'html', '1111111111111111'), { recursive: true })
  fs.writeFileSync(path.join(root, 'html', '1111111111111111', 'a.html'), 'old')
  const r = await run(['cache', 'prune', '--cache-dir', root, '--html-keep', '0', '--dry-run'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /would prune 1 HTML generation/)
  assert.equal(fs.existsSync(path.join(root, 'html', '1111111111111111')), true)
})
