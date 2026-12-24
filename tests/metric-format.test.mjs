import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatMemorySize,
  formatStorageSize,
  formatThroughput
} from '../src/renderer/src/utils/metric-format.ts'

test('metric formatters keep compact rates and sizes stable', () => {
  assert.equal(formatThroughput(undefined), '--')
  assert.equal(formatThroughput(0), '0 B/s')
  assert.equal(formatThroughput(0.5), '512 KB/s')
  assert.equal(formatThroughput(1.25), '1.25 MB/s')
  assert.equal(formatThroughput(128.4), '128 MB/s')

  assert.equal(formatMemorySize(undefined), '--')
  assert.equal(formatMemorySize(512), '512M')
  assert.equal(formatMemorySize(1536), '1.5G')
  assert.equal(formatMemorySize(128 * 1024), '128G')

  assert.equal(formatStorageSize(Number.NaN), '--')
  assert.equal(formatStorageSize(99.5), '99.5G')
  assert.equal(formatStorageSize(512), '512G')
  assert.equal(formatStorageSize(1536), '1.5T')
})
