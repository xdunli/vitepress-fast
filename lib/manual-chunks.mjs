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
    if (s.startsWith('\0') || s.includes('/node_modules/.vite/')) return 'framework'
    if (s.includes('plugin-vue:export-helper')) return 'framework'
    if (s.startsWith(clientApp) && s !== `${clientApp}/index.js`) return 'framework'
    if (vueRuntime.test(s)) return 'framework'
    // Merge theme into framework: vitepress client imports theme, and theme's
    // Vue SFCs need plugin-vue:export-helper (_export_sfc) from framework.
    // Keeping them in separate chunks creates a circular chunk dependency
    // (theme -> framework -> theme) that crashes with
    // "Cannot access '_export_sfc' before initialization".
    if (client && s.startsWith(clientTheme)) return 'framework'
    if (themeDir && s.startsWith(themeDir)) return 'framework'
    if (integrationsDir && s.startsWith(integrationsDir)) return 'framework'
    return undefined
  }
}
