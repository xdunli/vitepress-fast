// Verify the restored dist is complete and internally consistent.
// Usage: node verify.mjs [--repo <dir>] [--src <docsDir>] [--out <dist>] [--snapshot <dir>]

import fs from 'node:fs'
import path from 'node:path'
import { computeSnapshotFingerprint, readSnapshotMeta } from './lib/snapshot.mjs'
import { pluginTag } from './lib/version.mjs'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback
}
const repoRoot = arg('repo', '.')
const srcDir = arg('src', path.join(repoRoot, 'docs'))
const outDir = arg('out', path.join(srcDir, '.vitepress', 'dist'))
const snapshotDir = arg('snapshot', 'snapshot')

const errors = []
const meta = readSnapshotMeta(snapshotDir)
if (!meta) errors.push('snapshot meta missing')
else {
  const fp = await computeSnapshotFingerprint(repoRoot, srcDir, [pluginTag()])
  if (fp !== meta.fingerprint) errors.push('snapshot fingerprint does not match current sources')
}

const html = []
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.html')) html.push(p)
  }
}
if (fs.existsSync(outDir)) walk(outDir)
else errors.push(`dist missing: ${outDir}`)

let empty = 0
for (const f of html) {
  if (fs.statSync(f).size === 0) empty++
}
if (empty) errors.push(`${empty} empty html files`)

const buildTime = fs.existsSync(path.join(repoRoot, '.buildtime'))
  ? fs.readFileSync(path.join(repoRoot, '.buildtime'), 'utf8').trim()
  : ''
const footerSample = arg('footer-sample', '')
let footer = ''
let footerFile = ''
if (footerSample) {
  footerFile = path.resolve(footerSample)
} else {
  // Discover a page that actually carries the footer instead of assuming a
  // site-specific fixed path, which silently skipped the check on most sites.
  for (const f of html) {
    const s = fs.readFileSync(f, 'utf8')
    if (/<footer\b[^>]*>[\s\S]*?Build Time [^<]+/.test(s)) {
      footerFile = f
      break
    }
  }
}
if (footerFile && fs.existsSync(footerFile)) {
  const m = /<footer\b[^>]*>[\s\S]*?Build Time ([^<]+)/.exec(
    fs.readFileSync(footerFile, 'utf8')
  )
  footer = m ? m[1].trim() : ''
  if (buildTime && footer !== buildTime) {
    errors.push(`footer build time ${JSON.stringify(footer)} != .buildtime ${JSON.stringify(buildTime)}`)
  }
}

console.log(
  JSON.stringify(
    {
      pages: html.length,
      snapshotFingerprint: meta?.fingerprint?.slice(0, 12),
      buildTime,
      footer,
      footerFile: footerFile ? path.relative(outDir, footerFile).replace(/\\/g, '/') : '',
      errors
    },
    null,
    2
  )
)
if (errors.length) process.exitCode = 1
