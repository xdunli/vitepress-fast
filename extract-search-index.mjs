import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2] || '.vitepress/dist/assets/chunks'
const out = process.argv[3] || 'cache/search-index.json'
const map = {}
for (const f of fs.readdirSync(dir)) {
  const m = /^@localSearchIndex(.*?)\.[A-Za-z0-9_-]+\.js$/.exec(f)
  if (!m) continue
  const locale = m[1] || ''
  const s = fs.readFileSync(path.join(dir, f), 'utf8')
  const jsonText = /`([\s\S]*)`/.exec(s)?.[1]
  if (!jsonText) continue
  JSON.parse(jsonText)
  map[locale] = jsonText
}
if (!Object.keys(map).length) throw new Error('no local search index chunks found')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(map))
console.log('extracted locales:', Object.keys(map), 'bytes:', fs.statSync(out).size)
