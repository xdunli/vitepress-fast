// Machine limits as seen from inside a container.
//
// `os.availableParallelism()` and `os.totalmem()` report the host values, not
// the cgroup quota. A CI container limited to 2 CPUs / 4 GB on a 32-core /
// 64 GB runner therefore looked like a 16-worker machine and was immediately
// OOM-killed. Read the cgroup files when they exist and fall back to `os`.

import fs from 'node:fs'
import os from 'node:os'

function readTrim(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

/** `"200000 100000"` -> 2; `"max 100000"` -> null (unlimited). */
export function parseCpuMax(text) {
  const [quotaRaw, periodRaw] = String(text || '').trim().split(/\s+/)
  if (!quotaRaw || quotaRaw === 'max') return null
  const quota = Number(quotaRaw)
  const period = Number(periodRaw)
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) return null
  return Math.max(1, Math.floor(quota / period))
}

/** cgroup v2 `memory.max` / v1 `memory.limit_in_bytes`; null means unlimited. */
export function parseMemoryMax(text) {
  const value = String(text || '').trim()
  if (!value || value === 'max') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  // cgroup v1 reports a near-2^63 sentinel when no limit is configured.
  if (n >= 2 ** 60) return null
  return n
}

function cgroupCpuQuota() {
  const v2 = parseCpuMax(readTrim('/sys/fs/cgroup/cpu.max'))
  if (v2) return v2
  const quota = Number(readTrim('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'))
  const period = Number(readTrim('/sys/fs/cgroup/cpu/cpu.cfs_period_us'))
  if (Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0) {
    return Math.max(1, Math.floor(quota / period))
  }
  return null
}

function cgroupMemoryLimit() {
  return (
    parseMemoryMax(readTrim('/sys/fs/cgroup/memory.max')) ||
    parseMemoryMax(readTrim('/sys/fs/cgroup/memory/memory.limit_in_bytes'))
  )
}

/** Logical CPUs available to this process (cgroup quota included). */
export function detectCpuCount() {
  let cpus
  try {
    cpus = os.availableParallelism()
  } catch {
    cpus = os.cpus().length || 1
  }
  const quota = cgroupCpuQuota()
  return Math.max(1, quota ? Math.min(cpus, quota) : cpus)
}

/** Total memory visible to this process, capped by the cgroup limit. */
export function detectTotalMemory() {
  const total = os.totalmem()
  const limit = cgroupMemoryLimit()
  return limit ? Math.min(total, limit) : total
}

export function detectMachine() {
  return {
    cpus: detectCpuCount(),
    hostCpus: (() => {
      try {
        return os.availableParallelism()
      } catch {
        return os.cpus().length || 1
      }
    })(),
    memory: detectTotalMemory()
  }
}
