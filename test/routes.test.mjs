import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { ROUTE_PATHS, createRouteHandlers } from '../lib/routes.js'

function createRequest({ method = 'GET', url = ROUTE_PATHS.status, body = '' } = {}) {
  const stream = Readable.from(body.length > 0 ? [body] : [])
  return Object.assign(stream, { method, url })
}

function createResponse() {
  const record = { status: 0, headers: null, body: '' }
  return {
    record,
    writeHead(status, headers) {
      record.status = status
      record.headers = headers
    },
    end(body) {
      record.body = body ?? ''
    },
  }
}

async function call(handler, request) {
  const response = createResponse()
  await handler(request, response)
  return {
    status: response.record.status,
    headers: response.record.headers,
    body: response.record.body ? JSON.parse(response.record.body) : null,
  }
}

function createHarness({ failStatus = false } = {}) {
  const calls = { readRecent: [], saveConfig: [] }
  const hub = {
    async self() {
      if (failStatus) throw new Error('boom')
      return { tunnel: { url: 'https://a.trycloudflare.com' }, machine: { name: 'pc-a' } }
    },
    async publishNow() {
      return { ok: true, url: 'https://a.trycloudflare.com', changed: ['tunnels.md'] }
    },
  }
  const logStore = {
    async readRecent(options) {
      calls.readRecent.push(options)
      return [{ t: '2026-11-12T00:00:00.000Z', level: 'info', msg: 'hello' }]
    },
  }
  const handlers = createRouteHandlers({
    hub,
    logStore,
    getConfigView: () => ({ machineName: 'pc-a', token: '', tokenConfigured: false }),
    saveConfig: async (patch) => {
      calls.saveConfig.push(patch)
      return { ...patch, token: '', tokenConfigured: false }
    },
  })
  return { handlers, calls }
}

test('GET /status 返回状态与配置视图', async () => {
  const { handlers } = createHarness()
  const result = await call(handlers.status, createRequest())
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.status.tunnel.url, 'https://a.trycloudflare.com')
  assert.equal(result.body.config.tokenConfigured, false)
  assert.equal(result.headers['cache-control'], 'no-store')
})

test('GET /status 出错时返回 500', async () => {
  const { handlers } = createHarness({ failStatus: true })
  const result = await call(handlers.status, createRequest())
  assert.equal(result.status, 500)
  assert.equal(result.body.ok, false)
})

test('GET /logs 传递 hours 与 limit', async () => {
  const { handlers, calls } = createHarness()
  const result = await call(handlers.logs, createRequest({ url: `${ROUTE_PATHS.logs}?hours=6&limit=50` }))
  assert.equal(result.status, 200)
  assert.equal(result.body.entries.length, 1)
  assert.deepEqual(calls.readRecent[0], { hours: 6, limit: 50 })
})

test('POST /publish 触发立即更新，GET 被拒绝', async () => {
  const { handlers } = createHarness()
  const posted = await call(handlers.publish, createRequest({ method: 'POST', url: ROUTE_PATHS.publish }))
  assert.equal(posted.status, 200)
  assert.equal(posted.body.result.ok, true)

  const rejected = await call(handlers.publish, createRequest({ method: 'GET', url: ROUTE_PATHS.publish }))
  assert.equal(rejected.status, 405)
})

test('POST /config 保存配置，非法 JSON 返回 400', async () => {
  const { handlers, calls } = createHarness()
  const saved = await call(handlers.config, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.config,
    body: JSON.stringify({ machineName: 'workstation' }),
  }))
  assert.equal(saved.status, 200)
  assert.equal(saved.body.ok, true)
  assert.deepEqual(calls.saveConfig[0], { machineName: 'workstation' })

  const invalid = await call(handlers.config, createRequest({ method: 'POST', url: ROUTE_PATHS.config, body: '{oops' }))
  assert.equal(invalid.status, 400)
})

test('GET /config 返回配置视图', async () => {
  const { handlers } = createHarness()
  const result = await call(handlers.config, createRequest({ url: ROUTE_PATHS.config }))
  assert.equal(result.status, 200)
  assert.equal(result.body.config.machineName, 'pc-a')
})

const DEVICES = [
  { name: 'pc-a', url: 'https://a.trycloudflare.com', self: true, reachable: true, stale: false, updatedAt: '2026-12-03T00:00:00.000Z', ageSeconds: 5 },
  { name: 'pc-b', url: 'https://b.trycloudflare.com', self: false, reachable: true, stale: false, updatedAt: '2026-12-03T00:00:00.000Z', ageSeconds: 30 },
]

function createDeviceHarness({ localDirect = true, tokenStatus = 302 } = {}) {
  const tokens = new Map()
  const calls = { list: [] }
  const hub = {
    async list(options) {
      calls.list.push(options)
      return { gist: { id: 'gist-1', url: 'https://gist.github.com/x/gist-1' }, machines: DEVICES, warning: null }
    },
  }
  const deviceStore = {
    async ensure() {},
    hasToken: (name) => tokens.has(name.toLowerCase()),
    tokenFor: (name) => tokens.get(name.toLowerCase()) ?? '',
    async setToken(name, token) { tokens.set(name.toLowerCase(), token) },
    async clearToken(name) { return tokens.delete(name.toLowerCase()) },
  }
  const handlers = createRouteHandlers({
    hub,
    logStore: { async readRecent() { return [] } },
    getConfigView: () => ({}),
    saveConfig: async (patch) => patch,
    deviceStore,
    isLocalDirect: () => localDirect,
    now: () => '2026-12-03T00:00:00.000Z',
    fetchImpl: async () => ({ status: tokenStatus }),
  })
  return { handlers, calls, tokens }
}

test('GET /devices 返回本机与远程设备，带 token 配置状态', async () => {
  const { handlers, calls } = createDeviceHarness()
  const result = await call(handlers.devices, createRequest({ url: `${ROUTE_PATHS.devices}?probe=0` }))
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.localDirect, true)
  assert.equal(result.body.machines.length, 2)
  assert.equal(result.body.machines[0].self, true)
  assert.equal(result.body.machines[1].tokenConfigured, false)
  assert.deepEqual(calls.list[0], { probe: false })
})

test('POST /devices/token 校验通过后保存，401 时拒绝', async () => {
  const { handlers, tokens } = createDeviceHarness()
  const ok = await call(handlers.deviceToken, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.deviceToken,
    body: JSON.stringify({ name: 'pc-b', secret: 'https://b.trycloudflare.com/?auth=dsh_abcdefgh' }),
  }))
  assert.equal(ok.status, 200)
  assert.equal(ok.body.saved, true)
  assert.equal(tokens.get('pc-b'), 'dsh_abcdefgh')

  const rejectedHarness = createDeviceHarness({ tokenStatus: 401 })
  const rejected = await call(rejectedHarness.handlers.deviceToken, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.deviceToken,
    body: JSON.stringify({ name: 'pc-b', secret: 'dsh_abcdefgh' }),
  }))
  assert.equal(rejected.status, 400)
  assert.equal(rejected.body.ok, false)
})

test('POST /devices/token 拒绝本机、未知设备与非本机直连', async () => {
  const { handlers } = createDeviceHarness()
  const local = await call(handlers.deviceToken, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.deviceToken,
    body: JSON.stringify({ name: 'pc-a', secret: 'dsh_abcdefgh' }),
  }))
  assert.equal(local.status, 400)

  const unknown = await call(handlers.deviceToken, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.deviceToken,
    body: JSON.stringify({ name: 'pc-z', secret: 'dsh_abcdefgh' }),
  }))
  assert.equal(unknown.status, 404)

  const remote = createDeviceHarness({ localDirect: false })
  const denied = await call(remote.handlers.deviceToken, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.deviceToken,
    body: JSON.stringify({ name: 'pc-b', secret: 'dsh_abcdefgh' }),
  }))
  assert.equal(denied.status, 403)
})

test('GET /devices/open 有 token 时带 auth 跳转，没有时跳裸地址', async () => {
  const { handlers } = createDeviceHarness()
  const plain = await call(handlers.deviceOpen, createRequest({ url: `${ROUTE_PATHS.deviceOpen}?name=pc-b` }))
  assert.equal(plain.status, 302)
  assert.equal(plain.headers.location, 'https://b.trycloudflare.com/')

  await call(handlers.deviceToken, createRequest({
    method: 'POST',
    url: ROUTE_PATHS.deviceToken,
    body: JSON.stringify({ name: 'pc-b', secret: 'dsh_abcdefgh' }),
  }))
  const secured = await call(handlers.deviceOpen, createRequest({ url: `${ROUTE_PATHS.deviceOpen}?name=pc-b` }))
  assert.equal(secured.status, 302)
  assert.equal(secured.headers.location, 'https://b.trycloudflare.com/?auth=dsh_abcdefgh')

  const remote = createDeviceHarness({ localDirect: false })
  const denied = await call(remote.handlers.deviceOpen, createRequest({ url: `${ROUTE_PATHS.deviceOpen}?name=pc-b` }))
  assert.equal(denied.status, 403)
})

test('DELETE /devices/token 清除已保存的 token', async () => {
  const { handlers, tokens } = createDeviceHarness()
  tokens.set('pc-b', 'dsh_abcdefgh')
  const result = await call(handlers.deviceToken, createRequest({
    method: 'DELETE',
    url: `${ROUTE_PATHS.deviceToken}?name=pc-b`,
  }))
  assert.equal(result.status, 200)
  assert.equal(result.body.removed, true)
  assert.equal(tokens.has('pc-b'), false)
})
