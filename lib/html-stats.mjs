import fs from 'node:fs'
import path from 'node:path'

// HTML cache hit/miss counters live in different processes on the parallel
// paths. Each process writes one small JSON file; the parent unions them so a
// build report does not have to scrape human-readable logs.
export function writeHtmlStats(file, stats) {
  const data = {
    hits: Math.max(0, Number(stats?.hits) || 0),
    misses: Math.max(0, Number(stats?.misses) || 0),
    saves: Math.max(0, Number(stats?.saves) || 0)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data))
    fs.renameSync(tmp, file)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {}
    throw err
  }
  return data
}

export function collectHtmlStats(dir, prefix = 'html-stats-') {
  const total = { hits: 0, misses: 0, saves: 0, workers: 0 }
  if (!dir || !fs.existsSync(dir)) return total
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return total
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.json')) continue
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      total.hits += Math.max(0, Number(data.hits) || 0)
      total.misses += Math.max(0, Number(data.misses) || 0)
      total.saves += Math.max(0, Number(data.saves) || 0)
      total.workers += 1
    } catch {}
  }
  return total
}

export function readHtmlStats(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return {
      hits: Math.max(0, Number(data.hits) || 0),
      misses: Math.max(0, Number(data.misses) || 0),
      saves: Math.max(0, Number(data.saves) || 0),
      workers: Math.max(0, Number(data.workers) || 0)
    }
  } catch {
    return null
  }
}
