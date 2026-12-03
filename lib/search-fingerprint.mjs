// Fingerprint every input the full-site search index depends on.
// Markdown alone is not enough: base, cleanUrls, locales, rewrites, search
// options and serializable markdown options all change document ids/terms.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const SCHEMA = 'vitepress-fast-search-index-v2'

function serializableMarkdown(md) {
  if (!md) return {}
  const out = {}
  for (const [k, v] of Object.entries(md)) {
    // `shikiSetup` is installed by the plugin after resolveConfig; it must not
    // make the index fingerprint differ between the pre-apply cache check and
    // the post-apply cache write, or every build regenerates the index.
    if (k === 'config' || k === 'highlight' || k === 'shikiSetup') continue
    if (typeof v === 'function') out[k] = String(v)
    else if (v && typeof v === 'object') {
      try { out[k] = JSON.stringify(v) } catch { out[k] = '' }
    } else out[k] = v
  }
  return out
}

export async function searchSourceFingerprint(cfg) {
  const srcDir = cfg.srcDir
  const h = createHash('sha256')
  h.update(SCHEMA).update('\0')
  h.update(JSON.stringify({
    base: cfg.site?.base || '/',
    cleanUrls: !!cfg.cleanUrls,
    locales: cfg.site?.locales || {},
    rewrites: cfg.rewrites?.map || {},
    search: cfg.site?.themeConfig?.search?.options || {},
    markdown: serializableMarkdown(cfg.markdown)
  })).update('\0')
  if (cfg.configPath) {
    try {
      h.update(path.basename(cfg.configPath)).update('\0')
      h.update(await fs.promises.readFile(cfg.configPath)).update('\0')
      // Theme, component and data files live next to the config and can change
      // the rendered pages without touching any Markdown. Hash the whole
      // config directory, not just the entry file.
      const configDir = path.dirname(cfg.configPath)
      const configFiles = []
      const walkConfig = (dir, rel = '') => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name === 'node_modules' || entry.name === 'cache' || entry.name === 'dist' || entry.name === '.temp') continue
          const abs = path.join(dir, entry.name)
          const next = rel ? `${rel}/${entry.name}` : entry.name
          if (entry.isDirectory()) walkConfig(abs, next)
          else configFiles.push(next)
        }
      }
      walkConfig(configDir)
      configFiles.sort()
      for (const rel of configFiles) {
        h.update(rel).update('\0')
        h.update(await fs.promises.readFile(path.join(configDir, rel))).update('\0')
      }
      // Custom themes may live outside `.vitepress`; VitePress reports those
      // imports through configDeps. Hash them too so a theme edit invalidates
      // the search index even when the config directory itself is unchanged.
      for (const dep of cfg.configDeps || []) {
        const abs = path.resolve(dep)
        if (abs.startsWith(configDir + path.sep)) continue
        if (/[\\/]node_modules[\\/]/.test(abs)) continue
        if (!/\.(?:[cm]?[jt]sx?|json|vue|css|scss|sass|less|styl|md)$/i.test(abs)) continue
        try {
          h.update(path.relative(srcDir, abs).replace(/\\/g, '/')).update('\0')
          h.update(await fs.promises.readFile(abs)).update('\0')
        } catch {}
      }
    } catch {}
  }
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.vitepress' || e.name === 'node_modules' || e.name === 'public') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.md')) files.push(p)
    }
  }
  walk(srcDir)
  files.sort()
  const contents = await Promise.all(files.map((f) => fs.promises.readFile(f)))
  for (let i = 0; i < files.length; i++) {
    h.update(path.relative(srcDir, files[i]).replace(/\\/g, '/')).update('\0')
    h.update(contents[i]).update('\0')
  }
  return h.digest('hex')
}
