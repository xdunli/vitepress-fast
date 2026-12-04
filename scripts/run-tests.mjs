#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const mode = process.argv[2] ?? 'unit'
const directories = {
  unit: ['test'],
  integration: ['test/integration'],
  all: ['test', 'test/integration'],
}[mode]

if (!directories) {
  console.error(`Unknown test mode: ${mode}`)
  process.exit(2)
}

const files = []
for (const directory of directories) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    console.error(`Cannot read test directory ${directory}: ${error.message}`)
    process.exit(2)
  }

  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
      files.push(join(directory, entry.name))
    }
  }
}

if (files.length === 0) {
  console.error(`No test files found for mode: ${mode}`)
  process.exit(2)
}

files.sort()
const result = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
})

if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)
