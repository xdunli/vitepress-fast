import fs from 'node:fs'
import path from 'node:path'

/** Write a machine-readable summary for CI dashboards and benchmarks. */
export function writeBuildReport(file, data) {
  if (!file) return false
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const payload = { ...data, finishedAt: new Date().toISOString() }
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`)
    return true
  } catch {
    return false
  }
}
