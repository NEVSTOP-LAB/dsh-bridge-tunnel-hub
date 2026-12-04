import assert from 'node:assert/strict'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DeviceStore, deviceKey } from '../lib/device-store.js'

function temporaryFile() {
  return join(tmpdir(), `dsh-tunnel-hub-devices-${randomUUID()}`, 'devices.json')
}

test('机器名键统一小写并去空白', () => {
  assert.equal(deviceKey('  ThinkCentre-Yao '), 'thinkcentre-yao')
  assert.equal(deviceKey(''), '')
  assert.equal(deviceKey(null), '')
})

test('保存、读取、覆盖与清除 token', async () => {
  const file = temporaryFile()
  try {
    const store = new DeviceStore(file)
    await store.load()
    assert.equal(store.hasToken('pc-b'), false)

    await store.setToken('PC-B', 'dsh_first', { savedAt: '2026-12-01T00:00:00.000Z' })
    assert.equal(store.hasToken('pc-b'), true)
    assert.equal(store.tokenFor('PC-B'), 'dsh_first')

    await store.setToken('pc-b', 'dsh_second', { savedAt: '2026-12-02T00:00:00.000Z' })
    assert.equal(store.tokenFor('pc-b'), 'dsh_second')

    const removed = await store.clearToken('Pc-B')
    assert.equal(removed, true)
    assert.equal(store.hasToken('pc-b'), false)
    assert.equal(await store.clearToken('pc-b'), false)
  } finally {
    await rm(join(file, '..'), { recursive: true, force: true })
  }
})

test('凭据落盘后重新加载仍在，且格式只含必需字段', async () => {
  const file = temporaryFile()
  try {
    const first = new DeviceStore(file)
    await first.load()
    await first.setToken('node-1', 'dsh_abc12345', { savedAt: '2026-12-03T00:00:00.000Z' })

    const raw = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(raw.version, 1)
    assert.deepEqual(Object.keys(raw.devices), ['node-1'])
    assert.deepEqual(raw.devices['node-1'], {
      token: 'dsh_abc12345',
      name: 'node-1',
      savedAt: '2026-12-03T00:00:00.000Z',
    })

    const second = new DeviceStore(file)
    await second.load()
    assert.equal(second.tokenFor('node-1'), 'dsh_abc12345')
  } finally {
    await rm(join(file, '..'), { recursive: true, force: true })
  }
})

test('文件缺失或损坏时按空凭据继续', async () => {
  const file = temporaryFile()
  await mkdir(join(file, '..'), { recursive: true })
  const store = new DeviceStore(file)
  await store.load()
  assert.equal(store.configuredNames().length, 0)

  const { writeFile } = await import('node:fs/promises')
  await writeFile(file, '{oops', 'utf8')
  const broken = new DeviceStore(file)
  await broken.load()
  assert.equal(broken.configuredNames().length, 0)
})

test('空机器名或空 token 拒绝写入', async () => {
  const file = temporaryFile()
  try {
    const store = new DeviceStore(file)
    await store.load()
    await assert.rejects(() => store.setToken('', 'dsh_x'), /不能为空/)
    await assert.rejects(() => store.setToken('pc-b', ''), /不能为空/)
  } finally {
    await rm(join(file, '..'), { recursive: true, force: true })
  }
})
