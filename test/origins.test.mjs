import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_BRIDGE_PORT,
  bridgePortCandidates,
  bridgePortFromLog,
  callBridgeRpc,
  fetchAdminToken,
  hostnameOrigin,
  mergeOrigin,
  normalizeHostname,
  normalizeOrigin,
  probeBridge,
  readBridgePortHint,
  readCustomOrigins,
  registerHostnameOrigin,
} from '../lib/origins.js'

/** 造一个最小的 fetch 替身：按顺序回放响应，并记录每次请求。 */
function createFetch(responses) {
  const calls = []
  const queue = [...responses]
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET', body: options.body ? JSON.parse(options.body) : null })
    const next = queue.shift()
    if (!next) throw new Error('fetch 调用次数超出预期')
    if (next instanceof Error) throw next
    return {
      ok: next.status ? next.status < 400 : true,
      status: next.status ?? 200,
      async json() {
        if (next.json instanceof Error) throw next.json
        return next.json
      },
    }
  }
  return { fetchImpl, calls }
}

/** 一次成功的 RPC 响应。 */
function rpcOk(value) {
  return { json: { type: 'server-response', result: { ok: true, value } } }
}

test('主机名统一小写并去掉结尾的点', () => {
  assert.equal(normalizeHostname('NEVSTOP-LAB-GPD'), 'nevstop-lab-gpd')
  assert.equal(normalizeHostname('  Host.Example.COM. '), 'host.example.com')
  assert.equal(normalizeHostname(''), '')
  assert.equal(normalizeHostname(undefined), '')
  assert.equal(normalizeHostname('bad:3082'), '')
  assert.equal(normalizeHostname('bad/path'), '')
})

test('拼 Origin：端口非法或主机名为空时返回 null', () => {
  assert.equal(hostnameOrigin('NEVSTOP-LAB-GPD', 3082), 'http://nevstop-lab-gpd:3082')
  assert.equal(hostnameOrigin('host', '3082'), 'http://host:3082')
  assert.equal(hostnameOrigin('host', 0), null)
  assert.equal(hostnameOrigin('host', 70000), null)
  assert.equal(hostnameOrigin('', 3082), null)
  assert.equal(hostnameOrigin('host', 'abc'), null)
})

test('来源归一化：丢路径、主机名小写、只接受 http(s)', () => {
  assert.equal(normalizeOrigin('http://HOST:3082/path?x=1'), 'http://host:3082')
  assert.equal(normalizeOrigin('https://Example.com'), 'https://example.com')
  assert.equal(normalizeOrigin('ftp://host'), null)
  assert.equal(normalizeOrigin('not a url'), null)
  assert.equal(normalizeOrigin(undefined), null)
})

test('并入来源：大小写不敏感去重，已有条目原样保留', () => {
  assert.deepEqual(mergeOrigin([], 'http://host:3082'), { origins: ['http://host:3082'], added: true })
  assert.deepEqual(
    mergeOrigin(['http://other:3082'], 'http://host:3082'),
    { origins: ['http://other:3082', 'http://host:3082'], added: true },
  )
  // 已登记为小写时，再传大写不应追加重复项
  assert.deepEqual(
    mergeOrigin(['http://host:3082'], 'http://HOST:3082'),
    { origins: ['http://host:3082'], added: false },
  )
  assert.deepEqual(mergeOrigin(['http://host:3082'], 'bad'), { origins: ['http://host:3082'], added: false })
})

test('RPC 使用 client-request 信封并解出 value', async () => {
  const { fetchImpl, calls } = createFetch([rpcOk({ customOrigins: ['http://host:3082'] })])
  const value = await callBridgeRpc({
    baseUrl: 'http://127.0.0.1:3082/',
    endpoint: 'getStatus',
    payload: { adminToken: 'tok' },
    fetchImpl,
  })
  assert.deepEqual(value, { customOrigins: ['http://host:3082'] })
  assert.equal(calls[0].url, 'http://127.0.0.1:3082/dsh-bridge/getStatus')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].body.type, 'client-request')
  assert.equal(calls[0].body.method, 'getStatus')
  assert.deepEqual(calls[0].body.payload, { adminToken: 'tok' })
  assert.equal(typeof calls[0].body.rpcId, 'string')
})

test('RPC 返回 ok:false 时抛出桥接给的错误文案', async () => {
  const { fetchImpl } = createFetch([
    { json: { type: 'server-response', result: { ok: false, error: { message: '管理员密码错误' } } } },
  ])
  await assert.rejects(
    () => callBridgeRpc({ baseUrl: 'http://127.0.0.1:3082', endpoint: 'authAdminUnlock', fetchImpl }),
    /管理员密码错误/,
  )
})

test('RPC 在桥接没响应时给出可读错误', async () => {
  const { fetchImpl } = createFetch([new Error('connect ECONNREFUSED')])
  await assert.rejects(
    () => callBridgeRpc({ baseUrl: 'http://127.0.0.1:3082', endpoint: 'getStatus', fetchImpl }),
    /调用 dsh-bridge getStatus 失败：connect ECONNREFUSED/,
  )
})

test('领取管理令牌：读 adminToken，缺字段时报错', async () => {
  const ok = createFetch([{ json: { ok: true, adminToken: 'dsh_admin' } }])
  assert.equal(await fetchAdminToken({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: ok.fetchImpl }), 'dsh_admin')
  assert.equal(ok.calls[0].url, `http://127.0.0.1:3082/__dsh_bridge__/loopback-token`)
  assert.equal(ok.calls[0].method, 'GET')

  const missing = createFetch([{ json: { ok: true } }])
  await assert.rejects(
    () => fetchAdminToken({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: missing.fetchImpl }),
    /没有返回管理令牌/,
  )

  const rejected = createFetch([{ status: 403, json: { ok: false, error: 'Forbidden: loopback only' } }])
  await assert.rejects(
    () => fetchAdminToken({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: rejected.fetchImpl }),
    /拒绝签发管理令牌：HTTP 403/,
  )
})

test('读取来源走管理员视图，非数组时退化为空列表', async () => {
  const ok = createFetch([rpcOk({ customOrigins: ['http://a:3082', 42] })])
  assert.deepEqual(
    await readCustomOrigins({ baseUrl: 'http://127.0.0.1:3082', adminToken: 'tok', fetchImpl: ok.fetchImpl }),
    ['http://a:3082'],
  )
  const odd = createFetch([rpcOk({ customOrigins: 'nope' })])
  assert.deepEqual(
    await readCustomOrigins({ baseUrl: 'http://127.0.0.1:3082', adminToken: 'tok', fetchImpl: odd.fetchImpl }),
    [],
  )
})

test('登记来源：已存在时只读不写', async () => {
  const { fetchImpl, calls } = createFetch([
    { json: { ok: true, adminToken: 'tok' } },
    rpcOk({ customOrigins: ['http://host:3082'] }),
  ])
  const result = await registerHostnameOrigin({ baseUrl: 'http://127.0.0.1:3082', origin: 'http://host:3082', fetchImpl })
  assert.deepEqual(result, { ok: true, changed: false, origin: 'http://host:3082', origins: ['http://host:3082'] })
  assert.equal(calls.length, 2)
})

test('登记来源：缺失时合并后保存，并带上管理令牌', async () => {
  const { fetchImpl, calls } = createFetch([
    { json: { ok: true, adminToken: 'tok' } },
    rpcOk({ customOrigins: ['http://other:3082'] }),
    rpcOk({ customOrigins: ['http://other:3082', 'http://host:3082'] }),
  ])
  const result = await registerHostnameOrigin({ baseUrl: 'http://127.0.0.1:3082', origin: 'http://HOST:3082', fetchImpl })
  assert.equal(result.ok, true)
  assert.equal(result.changed, true)
  assert.deepEqual(result.origins, ['http://other:3082', 'http://host:3082'])
  assert.equal(calls.length, 3)
  assert.equal(calls[2].url, 'http://127.0.0.1:3082/dsh-bridge/saveCustomOrigins')
  assert.deepEqual(calls[2].body.payload, { adminToken: 'tok', origins: ['http://other:3082', 'http://host:3082'] })
})

test('登记来源：桥接不可达时返回错误而不是抛出', async () => {
  const { fetchImpl } = createFetch([new Error('connect ECONNREFUSED')])
  const result = await registerHostnameOrigin({ baseUrl: 'http://127.0.0.1:3082', origin: 'http://host:3082', fetchImpl })
  assert.equal(result.ok, false)
  assert.equal(result.changed, false)
  assert.match(result.error, /dsh-bridge 未响应/)
})

test('登记来源：桥接拒绝保存时把原因带出来', async () => {
  const { fetchImpl } = createFetch([
    { json: { ok: true, adminToken: 'tok' } },
    rpcOk({ customOrigins: [] }),
    { json: { type: 'server-response', result: { ok: false, error: { message: '请先在「安全认证」中设置访问密码' } } } },
  ])
  const result = await registerHostnameOrigin({ baseUrl: 'http://127.0.0.1:3082', origin: 'http://host:3082', fetchImpl })
  assert.equal(result.ok, false)
  assert.match(result.error, /安全认证/)
})

test('缺省端口与 dsh-bridge 保持一致', () => {
  assert.equal(DEFAULT_BRIDGE_PORT, 3082)
})

test('从 cloudflared 日志取桥接端口：取最后一次回环 url', () => {
  const text = [
    'INF Settings: map[protocol:quic url:http://127.0.0.1:3082]',
    'INF Settings: map[protocol:quic url:https://example.com:8443]',
    'INF Settings: map[protocol:quic url:http://localhost:4567]',
  ].join('\n')
  assert.equal(bridgePortFromLog(text), 4567)
  // 只有公网地址时不算本机桥接
  assert.equal(bridgePortFromLog('INF Settings: map[url:https://a.trycloudflare.com]'), 0)
  assert.equal(bridgePortFromLog(''), 0)
  assert.equal(bridgePortFromLog(undefined), 0)
})

test('从日志尾部嗅探端口：文件缺失时为 0', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'origins-log-'))
  try {
    const logPath = join(directory, 'cloudflared.log')
    await writeFile(logPath, 'INF Settings: map[url:http://127.0.0.1:3082]\n', 'utf8')
    assert.equal(await readBridgePortHint({ logPath }), 3082)
    assert.equal(await readBridgePortHint({ logPath: join(directory, 'missing.log') }), 0)
    assert.equal(await readBridgePortHint({}), 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('候选端口：缓存 → 日志 → 缺省，去重且丢弃非法值', () => {
  assert.deepEqual(bridgePortCandidates({ cached: '3082', fromLog: 3082 }), [{ port: 3082, source: '缓存' }])
  assert.deepEqual(bridgePortCandidates({ fromLog: 4000 }), [
    { port: 4000, source: 'cloudflared 日志' },
    { port: 3082, source: '缺省值' },
  ])
  assert.deepEqual(bridgePortCandidates({ cached: 'abc', fromLog: -1 }), [{ port: 3082, source: '缺省值' }])
  assert.deepEqual(bridgePortCandidates({ cached: 70000, fromLog: 3082 }), [{ port: 3082, source: 'cloudflared 日志' }])
})

test('端口探测：只有返回 JSON 的端口才算桥接', async () => {
  const ok = createFetch([{ json: { enabled: false } }])
  assert.equal(await probeBridge({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: ok.fetchImpl }), true)
  assert.equal(ok.calls[0].url, 'http://127.0.0.1:3082/__dsh_bridge__/auth-status')

  const notFound = createFetch([{ status: 404, json: {} }])
  assert.equal(await probeBridge({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: notFound.fetchImpl }), false)

  const html = createFetch([{ json: new Error('Unexpected token <') }])
  assert.equal(await probeBridge({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: html.fetchImpl }), false)

  const refused = createFetch([new Error('connect ECONNREFUSED')])
  assert.equal(await probeBridge({ baseUrl: 'http://127.0.0.1:3082', fetchImpl: refused.fetchImpl }), false)
})
