import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCpuMax, parseMemoryMax, detectMachine } from '../lib/system.mjs'
import { resolveWorkers, describeWorkers } from '../lib/workers.mjs'

test('parseCpuMax reads a cgroup v2 quota', () => {
  assert.equal(parseCpuMax('200000 100000'), 2)
  assert.equal(parseCpuMax('150000 100000'), 1)
  assert.equal(parseCpuMax('100000 100000'), 1)
})

test('parseCpuMax treats max and garbage as unlimited', () => {
  assert.equal(parseCpuMax('max 100000'), null)
  assert.equal(parseCpuMax(''), null)
  assert.equal(parseCpuMax('abc def'), null)
})

test('parseMemoryMax ignores the v1 unlimited sentinel', () => {
  assert.equal(parseMemoryMax('4294967296'), 4294967296)
  assert.equal(parseMemoryMax('9223372036854771712'), null)
  assert.equal(parseMemoryMax('max'), null)
  assert.equal(parseMemoryMax(''), null)
})

test('detectMachine reports at least one CPU and some memory', () => {
  const m = detectMachine()
  assert.ok(m.cpus >= 1)
  assert.ok(m.hostCpus >= m.cpus)
  assert.ok(m.memory > 0)
})

test('--workers wins over the environment', () => {
  const old = process.env.VITEPRESS_FAST_WORKERS
  process.env.VITEPRESS_FAST_WORKERS = '7'
  try {
    assert.deepEqual(resolveWorkers('3'), { workers: 3, source: '--workers' })
    assert.equal(resolveWorkers('').workers, 7)
  } finally {
    if (old === undefined) delete process.env.VITEPRESS_FAST_WORKERS
    else process.env.VITEPRESS_FAST_WORKERS = old
  }
})

test('worker counts are capped before they can spawn an absurd number of processes', () => {
  const old = process.env.VITEPRESS_FAST_WORKERS
  process.env.VITEPRESS_FAST_WORKERS = '10000'
  try {
    assert.equal(resolveWorkers('').workers, 64)
    assert.equal(resolveWorkers('999').workers, 64)
  } finally {
    if (old === undefined) delete process.env.VITEPRESS_FAST_WORKERS
    else process.env.VITEPRESS_FAST_WORKERS = old
  }
})

test('describeWorkers pluralises', () => {
  assert.match(describeWorkers({ workers: 1, source: 'x' }), /1 worker —/)
  assert.match(describeWorkers({ workers: 4, source: 'x' }), /4 workers —/)
})
