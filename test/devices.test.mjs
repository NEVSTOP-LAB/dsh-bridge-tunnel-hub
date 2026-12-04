import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildAuthUrl,
  extractAuthToken,
  isLoopbackDirect,
  toDeviceRow,
  verifyDeviceToken,
} from '../lib/devices.js'

test('从裸 token 与免密链接里取出 token', () => {
  assert.equal(extractAuthToken('dsh_5f0f9a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d'), 'dsh_5f0f9a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d')
  assert.equal(
    extractAuthToken('https://calm-wind.trycloudflare.com/?auth=dsh_5f0f9a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d'),
    'dsh_5f0f9a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d',
  )
  assert.equal(extractAuthToken('复制这段话：https://x.trycloudflare.com/?auth=dsh_abcdefgh&lang=zh'), 'dsh_abcdefgh')
  assert.equal(extractAuthToken('https://x.trycloudflare.com/'), null)
  assert.equal(extractAuthToken('   '), null)
  assert.equal(extractAuthToken('短'), null)
})

test('组装免密跳转地址时清掉原有查询与片段', () => {
  assert.equal(
    buildAuthUrl('https://calm-wind.trycloudflare.com/some/path?x=1#frag', 'dsh_abcdefgh'),
    'https://calm-wind.trycloudflare.com/?auth=dsh_abcdefgh',
  )
  assert.equal(
    buildAuthUrl('http://192.168.1.9:52160', 'dsh_abcdefgh'),
    'http://192.168.1.9:52160/?auth=dsh_abcdefgh',
  )
  assert.throws(() => buildAuthUrl('ftp://x', 'dsh_abcdefgh'), /http/)
})

function response(status, headers = {}) {
  return { status, headers: new Map(Object.entries(headers)) }
}

test('校验 token：302 视为通过，401 视为 token 不对，200 视为未开认证', async () => {
  const ok = await verifyDeviceToken({
    url: 'https://a.trycloudflare.com',
    token: 'dsh_abcdefgh',
    fetchImpl: async () => response(302, { location: '/' }),
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.protected, true)

  const rejected = await verifyDeviceToken({
    url: 'https://a.trycloudflare.com',
    token: 'dsh_abcdefgh',
    fetchImpl: async () => response(401),
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.protected, true)

  const open = await verifyDeviceToken({
    url: 'https://a.trycloudflare.com',
    token: 'dsh_abcdefgh',
    fetchImpl: async () => response(200),
  })
  assert.equal(open.ok, true)
  assert.equal(open.protected, false)
})

test('校验 token：网络错误与超时给出可读原因', async () => {
  const failed = await verifyDeviceToken({
    url: 'https://a.trycloudflare.com',
    token: 'dsh_abcdefgh',
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED') },
  })
  assert.equal(failed.ok, false)
  assert.match(failed.reason, /ECONNREFUSED/)

  const timedOut = await verifyDeviceToken({
    url: 'https://a.trycloudflare.com',
    token: 'dsh_abcdefgh',
    fetchImpl: async () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    },
  })
  assert.equal(timedOut.ok, false)
  assert.match(timedOut.reason, /超时/)
})

test('只有本机直连（无隧道头）才算 localDirect', () => {
  const request = (address, headers = {}) => ({ socket: { remoteAddress: address }, headers })
  assert.equal(isLoopbackDirect(request('127.0.0.1')), true)
  assert.equal(isLoopbackDirect(request('::1')), true)
  assert.equal(isLoopbackDirect(request('::ffff:127.0.0.1')), true)
  assert.equal(isLoopbackDirect(request('192.168.1.20')), false)
  assert.equal(isLoopbackDirect(request('127.0.0.1', { 'cf-ray': 'x' })), false)
  assert.equal(isLoopbackDirect(request('127.0.0.1', { 'x-dsh-internal-tunnel': 'secret' })), false)
})

test('设备行带上 token 是否已配置与能否免密', () => {
  const store = {
    hasToken: (name) => name === 'pc-b',
  }
  const row = toDeviceRow({
    name: 'pc-b',
    url: 'https://b.trycloudflare.com',
    self: false,
    reachable: true,
    stale: false,
    updatedAt: '2026-12-03T00:00:00.000Z',
    ageSeconds: 12,
  }, store, true)
  assert.equal(row.tokenConfigured, true)
  assert.equal(row.canUseToken, true)
  assert.equal(row.reachable, true)
  assert.equal(row.url, 'https://b.trycloudflare.com')
})
