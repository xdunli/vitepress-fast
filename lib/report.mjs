import fs from 'node:fs'
import path from 'node:path'

/** Write a machine-readable summary for CI dashboards and benchmarks. */
export function writeBuildReport(file, data) {
  if (!file) return false
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const payload = { ...data, finishedAt: new Date().toISOString() }
    const tmp = `${file}.${process.pid}.tmp`
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`)
      fs.renameSync(tmp, file)
    } catch (err) {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {}
      throw err
    }
    return true
  } catch {
    return false
  }
}
