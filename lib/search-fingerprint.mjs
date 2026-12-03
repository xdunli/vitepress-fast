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
    if (k === 'config' || k === 'highlight') continue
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
