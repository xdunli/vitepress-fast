import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let clientDir = ''
try {
  clientDir = path.dirname(require.resolve('vitepress/package.json')) + '/dist/client'
} catch {
  // the consuming project resolves vitepress from its own node_modules
}

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/$/, '')

/**
 * A cheap, deterministic replacement for VitePress' manualChunks.
 *
 * VitePress' default implementation calls staticImportedByEntry() recursively
 * for every module. With >1300 page entries that graph walk dominates the
 * client bundle phase. We instead classify modules by path, which produces a
 * functionally equivalent split (framework / theme / per-page) without the
 * recursive importer walk.
 */
export function makeManualChunks(siteConfig) {
  const themeDir = norm(siteConfig?.themeDir)
  const srcDir = norm(siteConfig?.srcDir)
  const projectRoot = srcDir ? norm(path.dirname(srcDir)) : ''
  const integrationsDir = projectRoot ? `${projectRoot}/integrations` : ''
  const client = norm(clientDir)
  const clientApp = `${client}/app`
  const clientTheme = `${client}/theme-default`
  const vueRuntime = /node_modules\/@vue\/(runtime|shared|reactivity)\//

  return function manualChunks(id) {
    const s = norm(id.split('?')[0])
    if (s.includes('plugin-vue:export-helper')) return 'framework'
    if (s.startsWith(clientApp) && s !== `${clientApp}/index.js`) return 'framework'
    if (vueRuntime.test(s)) return 'framework'
    // Keep theme/integration code out of framework. Theme code varies with
    // each shard's page subset, so folding it into framework made every shard
    // emit a different runtime; cross-shard SPA navigation then loaded a second
    // Vue instance and ClientOnly never mounted. This mirrors VitePress' own
    // manualChunks, which also splits theme code into a separate chunk
    // (export-helper stays in framework, so SFCs get _export_sfc without a
    // cycle). It is applied only to the client build; SSR keeps native chunking.
    if (client && s.startsWith(clientTheme)) return 'theme'
    if (themeDir && s.startsWith(themeDir)) return 'theme'
    if (integrationsDir && s.startsWith(integrationsDir)) return 'theme'
    return undefined
  }
}
