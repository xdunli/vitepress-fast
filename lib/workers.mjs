// Decide how many shard processes to run.
//
// The default used to be a hard-coded 4. It is now derived from the machine,
// but deliberately *not* `os.cpus().length`: a VitePress shard is a full Node
// process that re-bundles the theme/app shell, so the build does not scale
// linearly. Measured on an 8-core / 24 GB box: 4 shards = 66-78 s,
// 5 shards = slower (CPU + GC contention).
//
// Heuristic: half the logical cores (leave the rest for the parent process,
// the merge step, the OS and whatever else the user is running), capped at 6
// (past that, the per-shard fixed cost dominates), and capped by RAM at one
// shard per ~3 GB.
//
// Override order: `--workers N` > `VITEPRESS_FAST_WORKERS` > heuristic.

import { detectMachine } from './system.mjs'
import { vitepressInfo } from './vp-compat.mjs'

const GB = 1024 ** 3
const MAX_AUTO = 6
const MAX_WORKERS = 64

export function resolveWorkers(explicit) {
  const fromFlag = Number(explicit)
  if (Number.isFinite(fromFlag) && fromFlag >= 1) {
    return { workers: Math.min(MAX_WORKERS, Math.floor(fromFlag)), source: '--workers' }
  }
  const fromEnv = Number(process.env.VITEPRESS_FAST_WORKERS)
  if (Number.isFinite(fromEnv) && fromEnv >= 1) {
    return {
      workers: Math.min(MAX_WORKERS, Math.floor(fromEnv)),
      source: 'VITEPRESS_FAST_WORKERS'
    }
  }

  const machine = detectMachine()
  const cpus = machine.cpus
  const ramGB = machine.memory / GB
  // VitePress 2 (Rolldown + async Shiki) holds noticeably more per process.
  const perWorkerGB = vitepressInfo().isV2 ? 4 : 3
  const byCpu = Math.max(1, Math.floor(cpus / 2))
  const byRam = Math.max(1, Math.floor(ramGB / perWorkerGB))
  const workers = Math.max(1, Math.min(byCpu, MAX_AUTO, byRam))
  const cgroup = machine.hostCpus > cpus ? `, cgroup ${cpus}` : ''
  const reason = `auto: ${machine.hostCpus} cores${cgroup}, ${Math.round(ramGB)} GB RAM, ~${perWorkerGB} GB/worker`
  return { workers, source: reason }
}

export function describeWorkers(result) {
  return `${result.workers} ${result.workers === 1 ? 'worker' : 'workers'} — ${result.source}`
}
