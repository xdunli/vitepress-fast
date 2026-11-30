import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2] || 'profiles'
const file = fs.readdirSync(dir).filter((f) => f.endsWith('.cpuprofile')).sort().at(-1)
const p = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
const byId = new Map(p.nodes.map((n) => [n.id, n]))
const self = new Map()
let total = 0
for (let i = 0; i < p.samples.length; i++) {
  const dt = p.timeDeltas[i] || 0
  total += dt
  const n = byId.get(p.samples[i])
  if (!n) continue
  const f = n.callFrame
  const key = `${f.functionName || '(anonymous)'} @ ${String(f.url || '').replace(/^file:\/\/\//, '').split('/').slice(-2).join('/')}:${f.lineNumber + 1}`
  self.set(key, (self.get(key) || 0) + dt)
}
const byUrl = new Map()
for (const [k, us] of self) {
  const url = k.split(' @ ')[1] || ''
  byUrl.set(url, (byUrl.get(url) || 0) + us)
}
console.log('\n=== by url ===')
for (const [url, us] of [...byUrl.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
  console.log(`${(us / 1e6).toFixed(2).padStart(8)}s  ${url}`)
}

const rows = [...self.entries()]
  .map(([k, us]) => ({ k, s: us / 1e6 }))
  .sort((a, b) => b.s - a.s)
console.log(`profile total: ${(total / 1e6).toFixed(2)}s`)
for (const r of rows.slice(0, 60)) {
  console.log(`${r.s.toFixed(2).padStart(8)}s  ${r.k}`)
}
