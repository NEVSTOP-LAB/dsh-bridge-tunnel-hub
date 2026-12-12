/**
 * 把本机主机名来源登记进 dsh-bridge 的「自定义允许来源」。
 *
 * 局域网里 DHCP 会让 IP 一直变，而 dsh-bridge 的 WebSocket 升级要求 `Origin` 命中
 * 允许列表（只按网卡 IP 枚举）。用主机名访问时页面能打开、实时通道却一直握手失败，
 * 界面表现为「重新连接中」。主机名不随 DHCP 变化，登记一次即可长期可用。
 *
 * 这里不直接改 dsh-bridge 的 `config.json`：那份文件只在插件启动时读取，改完要重启
 * DSH 才生效。改用 dsh-bridge 自己的 HTTP RPC（`POST /dsh-bridge/<endpoint>`，
 * 信封为 `client-request`），保存即生效，并与其他来源共享同一套归一化规则。
 *
 * @module dsh-bridge-tunnel-hub/origins
 */

import { open } from 'node:fs/promises'

/** dsh-bridge 代理端口缺省值，与其自身 `config.port ?? 3082` 一致。 */
export const DEFAULT_BRIDGE_PORT = 3082

/** 嗅探端口时从日志尾部读多少字节：端口只在最近的启动行里，不必整文件读。 */
export const LOG_TAIL_BYTES = 64 * 1024

/** 本机特权令牌端点：只接受真正的回环连接，响应体含 adminToken。 */
export const LOOPBACK_TOKEN_PATH = '/__dsh_bridge__/loopback-token'

/** 桥接在访问认证之前处理的探活端点：返回 JSON 才算"这个端口上真是 dsh-bridge"。 */
export const AUTH_STATUS_PATH = '/__dsh_bridge__/auth-status'

/** dsh-bridge 的 HTTP RPC 前缀，路径形式为 `<前缀>/<endpoint>`。 */
export const BRIDGE_RPC_PREFIX = '/dsh-bridge'

/** RPC 请求信封类型。 */
const CLIENT_REQUEST = 'client-request'

/** 单次桥接调用超时（毫秒）：桥接就在本机，慢到超过这个值基本等于没在跑。 */
export const DEFAULT_TIMEOUT_MS = 5000

/**
 * 收敛主机名：去空白、转小写、去掉结尾的点。
 *
 * 浏览器发 `Origin` 时主机名一律小写，而 dsh-bridge 的允许列表是精确字符串比较，
 * 所以登记值也必须小写，否则写进去也不会命中。
 *
 * @param {unknown} value 原始主机名。
 * @returns {string} 收敛后的主机名；非法时为空串。
 */
export function normalizeHostname(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text.length === 0) return ''
  const trimmed = text.endsWith('.') ? text.slice(0, -1) : text
  // 主机名里出现空白、斜杠或冒号（含端口/IPv6 括号）一律视为非法，避免拼出怪地址。
  if (/[\s/:?#]/.test(trimmed)) return ''
  return trimmed
}

/**
 * 由主机名与端口拼出 `Origin`。
 *
 * @param {unknown} hostname 主机名。
 * @param {unknown} port 端口。
 * @returns {string|null} 形如 `http://host:port`；任一参数非法时返回 null。
 */
export function hostnameOrigin(hostname, port) {
  const host = normalizeHostname(hostname)
  const value = Number(port)
  if (!host) return null
  if (!Number.isInteger(value) || value <= 0 || value > 65535) return null
  return `http://${host}:${value}`
}

/**
 * 收敛一个来源字符串为 `scheme://host:port`（小写主机、去掉路径与查询）。
 *
 * @param {unknown} text 来源。
 * @returns {string|null} 收敛结果；非 http(s) 绝对地址时返回 null。
 */
export function normalizeOrigin(text) {
  if (typeof text !== 'string') return null
  let url
  try {
    url = new URL(text.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname) return null
  return `${url.protocol}//${url.hostname.toLowerCase()}${url.port ? `:${url.port}` : ''}`
}

/**
 * 把来源并入列表：已存在（大小写不敏感）就不重复添加。
 *
 * 列表里已有的旧值原样保留——本插件只负责补上本机主机名这一条，不替用户清理别的来源。
 *
 * @param {string[]} existing 现有来源。
 * @param {string} origin 要补的来源。
 * @returns {{ origins: string[], added: boolean }} 合并结果与是否新增。
 */
export function mergeOrigin(existing, origin) {
  const current = Array.isArray(existing) ? existing.filter((item) => typeof item === 'string' && item.length > 0) : []
  const target = normalizeOrigin(origin)
  if (!target) return { origins: [...current], added: false }
  const known = new Set(current.map((item) => normalizeOrigin(item) ?? item.toLowerCase()))
  if (known.has(target)) return { origins: [...current], added: false }
  return { origins: [...current, target], added: true }
}

/** cloudflared 启动行里桥接自身地址的形态：`url:http://127.0.0.1:3082`。 */
const BRIDGE_URL_IN_LOG = /url:(https?):\/\/([^\s\]]+)/g

/** 回环主机名判定。 */
function isLoopbackHost(hostname) {
  const host = String(hostname ?? '').toLowerCase()
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}

/**
 * 从 cloudflared 日志文本里取桥接端口：取**最后一次**出现的回环 `url:`。
 *
 * dsh-bridge 把隧道指向自己，启动行会写 `url:http://127.0.0.1:<代理端口>`；进程重启后
 * 新的一行在末尾，所以取最后一条就是当前端口。换了端口也无需用户配置。
 *
 * @param {unknown} text 日志文本。
 * @returns {number} 端口；找不到时为 0。
 */
export function bridgePortFromLog(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let port = 0
  for (const match of text.matchAll(BRIDGE_URL_IN_LOG)) {
    let url
    try {
      url = new URL(`${match[1]}://${match[2]}`)
    } catch {
      continue
    }
    if (!isLoopbackHost(url.hostname)) continue
    const value = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    if (Number.isInteger(value) && value > 0 && value <= 65535) port = value
  }
  return port
}

/**
 * 读 cloudflared 日志尾部并嗅探桥接端口。
 *
 * 只读尾部固定字节：端口只写在最近的启动行里，日志可能已经很大。
 *
 * @param {{ logPath?: string, tailBytes?: number }} options 日志路径与读取字节数。
 * @returns {Promise<number>} 端口；文件缺失或读不出时为 0。
 */
export async function readBridgePortHint({ logPath, tailBytes = LOG_TAIL_BYTES } = {}) {
  if (!logPath) return 0
  let handle
  try {
    handle = await open(logPath, 'r')
    const { size } = await handle.stat()
    const length = Math.min(size, Math.max(1, Number(tailBytes) || LOG_TAIL_BYTES))
    if (length <= 0) return 0
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, size - length)
    return bridgePortFromLog(buffer.toString('utf8'))
  } catch {
    return 0
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * 组装候选端口：缓存 → 日志 → 缺省值，去重并标明来源。
 *
 * @param {{ cached?: unknown, fromLog?: unknown, fallback?: number }} options 各来源。
 * @returns {{ port: number, source: string }[]} 候选列表。
 */
export function bridgePortCandidates({ cached = 0, fromLog = 0, fallback = DEFAULT_BRIDGE_PORT } = {}) {
  const list = []
  const push = (value, source) => {
    const port = Number(value)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return
    if (list.some((item) => item.port === port)) return
    list.push({ port, source })
  }
  push(cached, '缓存')
  push(fromLog, 'cloudflared 日志')
  push(fallback, '缺省值')
  return list
}

/**
 * 探测某个端口上是否真是 dsh-bridge。
 *
 * `/__dsh_bridge__/auth-status` 在访问认证之前处理、不需要凭据，返回 JSON；
 * DSH 原生端口上同一路径不是这个响应，据此区分桥接端口与别的本地服务。
 *
 * @param {{ baseUrl: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options 探测参数。
 * @returns {Promise<boolean>} 是桥接则为 true。
 */
export async function probeBridge({ baseUrl, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  try {
    const response = await fetchWithTimeout(fetchImpl, `${String(baseUrl).replace(/\/+$/, '')}${AUTH_STATUS_PATH}`, {
      method: 'GET',
      headers: { 'user-agent': 'dsh-bridge-tunnel-hub' },
    }, timeoutMs)
    if (!response.ok) return false
    const body = await response.json()
    return body !== null && typeof body === 'object'
  } catch {
    return false
  }
}

/** 带超时的 fetch；超时以 AbortError 形式抛出。 */
async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(500, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 调用 dsh-bridge 的一个 RPC 端点。
 *
 * 信封与 dsh-bridge 的登录页解锁同一套：`{ type: 'client-request', rpcId, method, payload }`，
 * 响应为 `{ type: 'server-response', result: { ok, value } }` 或 `result.error`。
 *
 * @param {{ baseUrl: string, endpoint: string, payload?: object, fetchImpl?: typeof fetch, timeoutMs?: number }} options 调用参数。
 * @returns {Promise<unknown>} `result.value`。
 */
export async function callBridgeRpc({ baseUrl, endpoint, payload = {}, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}${BRIDGE_RPC_PREFIX}/${endpoint}`
  let response
  try {
    response = await fetchWithTimeout(fetchImpl, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'dsh-bridge-tunnel-hub' },
      body: JSON.stringify({
        type: CLIENT_REQUEST,
        rpcId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        method: endpoint,
        payload,
      }),
    }, timeoutMs)
  } catch (error) {
    const reason = error?.name === 'AbortError' ? '超时' : (error?.message ?? String(error))
    throw new Error(`调用 dsh-bridge ${endpoint} 失败：${reason}`)
  }
  if (!response.ok) throw new Error(`调用 dsh-bridge ${endpoint} 失败：HTTP ${response.status}`)
  let body = null
  try {
    body = await response.json()
  } catch {
    throw new Error(`调用 dsh-bridge ${endpoint} 失败：响应不是 JSON`)
  }
  const result = body?.result
  if (!result || typeof result !== 'object') throw new Error(`调用 dsh-bridge ${endpoint} 失败：响应缺少 result`)
  if (result.ok === false) throw new Error(result.error?.message ?? `调用 dsh-bridge ${endpoint} 被拒绝`)
  return result.value
}

/**
 * 领取本机特权令牌。
 *
 * 该端点只对真正的回环连接签发（隧道转发的流量另有判据），本插件运行在 DSH 宿主进程内，
 * 天然满足；请求不带 `Origin` 头，因此也不会触发跨域来源检查。
 *
 * @param {{ baseUrl: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options 调用参数。
 * @returns {Promise<string>} adminToken。
 */
export async function fetchAdminToken({ baseUrl, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}${LOOPBACK_TOKEN_PATH}`
  let response
  try {
    response = await fetchWithTimeout(fetchImpl, url, {
      method: 'GET',
      headers: { 'user-agent': 'dsh-bridge-tunnel-hub' },
    }, timeoutMs)
  } catch (error) {
    const reason = error?.name === 'AbortError' ? '超时' : (error?.message ?? String(error))
    throw new Error(`dsh-bridge 未响应：${reason}`)
  }
  if (!response.ok) throw new Error(`dsh-bridge 拒绝签发管理令牌：HTTP ${response.status}`)
  let body = null
  try {
    body = await response.json()
  } catch {
    throw new Error('dsh-bridge 返回的令牌不是 JSON')
  }
  const token = typeof body?.adminToken === 'string' ? body.adminToken : ''
  if (!token) throw new Error('dsh-bridge 没有返回管理令牌')
  return token
}

/**
 * 读取当前的「自定义允许来源」。
 *
 * `getStatus` 只在管理员视图下返回该字段，所以必须先拿到 adminToken，否则永远读到空列表
 * ——那会让每次扫描都误判成"还没登记"，反复写同一个值。
 *
 * @param {{ baseUrl: string, adminToken: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options 调用参数。
 * @returns {Promise<string[]>} 现有来源。
 */
export async function readCustomOrigins({ baseUrl, adminToken, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const status = await callBridgeRpc({ baseUrl, endpoint: 'getStatus', payload: { adminToken }, fetchImpl, timeoutMs })
  const list = status?.customOrigins
  return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : []
}

/**
 * 登记本机主机名来源：已存在则什么都不做。
 *
 * @param {{ baseUrl: string, origin: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options 调用参数。
 * @returns {Promise<{ ok: boolean, changed: boolean, origin: string, origins: string[], error?: string }>} 结果。
 */
export async function registerHostnameOrigin({ baseUrl, origin, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const target = normalizeOrigin(origin)
  if (!target) return { ok: false, changed: false, origin: String(origin ?? ''), origins: [], error: '来源格式非法' }
  let adminToken
  try {
    adminToken = await fetchAdminToken({ baseUrl, fetchImpl, timeoutMs })
  } catch (error) {
    return { ok: false, changed: false, origin: target, origins: [], error: error?.message ?? String(error) }
  }
  let existing
  try {
    existing = await readCustomOrigins({ baseUrl, adminToken, fetchImpl, timeoutMs })
  } catch (error) {
    return { ok: false, changed: false, origin: target, origins: [], error: error?.message ?? String(error) }
  }
  const merged = mergeOrigin(existing, target)
  if (!merged.added) return { ok: true, changed: false, origin: target, origins: existing }
  try {
    const saved = await callBridgeRpc({
      baseUrl,
      endpoint: 'saveCustomOrigins',
      payload: { adminToken, origins: merged.origins },
      fetchImpl,
      timeoutMs,
    })
    const list = Array.isArray(saved?.customOrigins) ? saved.customOrigins : merged.origins
    return { ok: true, changed: true, origin: target, origins: list }
  } catch (error) {
    return { ok: false, changed: false, origin: target, origins: existing, error: error?.message ?? String(error) }
  }
}
