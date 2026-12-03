import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { patchHtmlCacheSource } from './html-cache-patch.mjs'

const require = createRequire(path.join(process.cwd(), 'package.json'))

/**
 * VitePress runs the client and server Rollup builds sequentially:
 *   clientResult = await build(clientConfig)
 *   serverResult = await build(serverConfig)
 * They write to different directories and are independent, so run them in
 * parallel. We patch a copy of the internal chunk (never the original) and
 * import its exported build().
 *
 * When `htmlCache` is true the same copy also gains the opt-in `renderPage`
 * cache hook, so `--no-shard --html-cache` does not have to choose between the
 * cache and parallel client/server builds.
 *
 * VitePress 2 moved to Vite 8 / Rolldown and changed this chunk, so the
 * caller only uses this path on 1.x.
 */
export function prepareParallelBuild({ htmlCache = false } = {}) {
  const nodeDir = path.dirname(require.resolve('vitepress'))
  const candidates = fs
    .readdirSync(nodeDir)
    .filter((f) => f.startsWith('chunk-') && f.endsWith('.js'))
    .map((f) => path.join(nodeDir, f))
  const sourceFile = candidates.find((f) =>
    fs.readFileSync(f, 'utf8').includes('building client + server bundles')
  )
  if (!sourceFile) throw new Error('[vitepress-fast] cannot locate VitePress bundle function')
  const source = fs.readFileSync(sourceFile, 'utf8')
  const sequential = `    clientResult = config.mpa ? null : await build$1(await resolveViteConfig(false));
    serverResult = await build$1(
      await resolveViteConfig(true)
    );`
  const parallel = `    const __vpFastPair = await Promise.all([
      config.mpa ? Promise.resolve(null) : resolveViteConfig(false).then((c) => build$1(c)),
      resolveViteConfig(true).then((c) => build$1(c))
    ]);
    clientResult = __vpFastPair[0];
    serverResult = __vpFastPair[1];`
  if (!source.includes(sequential)) {
    throw new Error('[vitepress-fast] VitePress bundle layout changed; parallel build patch not applied')
  }
  let patched = source.replace(sequential, parallel)
  // Client and SSR builds must not share Vite's dependency cache dir.
  // Only the occurrence inside `resolveViteConfig(ssr)` has an `ssr` binding;
  // a blanket replaceAll would also inject it into buildMPAClient/createServer
  // and crash those paths with ReferenceError.
  patched = patched.replace(
    'const resolveViteConfig = async (ssr) => ({\n    root: config.srcDir,\n    cacheDir: config.cacheDir,',
    'const resolveViteConfig = async (ssr) => ({\n    root: config.srcDir,\n    cacheDir: config.cacheDir + (ssr ? "-ssr" : "-client"),'
  )
  // CJS packages such as @xterm/xterm cannot be imported by Node ESM with
  // named exports during SSR; bundle them instead of externalizing.
  patched = patched.replace(
    'noExternal: ["vitepress", "@docsearch/css"]',
    'noExternal: ["vitepress", "@docsearch/css", "@xterm/xterm", "@xterm/addon-fit"]'
  )
  if (htmlCache) patched = patchHtmlCacheSource(patched)
  const hash = createHash('sha256').update(patched).digest('hex').slice(0, 12)
  const target = path.join(nodeDir, `chunk-vitepress-fast-${hash}.mjs`)
  if (!fs.existsSync(target)) {
    // Write-then-rename so concurrent workers never import a half-written file.
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, patched)
    fs.renameSync(tmp, target)
  }
  return target
}

export async function createParallelBuild(options = {}) {
  const target = prepareParallelBuild(options)
  const mod = await import(pathToFileURL(target).href)
  return { ...mod, build: mod.build || mod.b }
}
