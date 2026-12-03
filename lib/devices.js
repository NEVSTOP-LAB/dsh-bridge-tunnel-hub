/**
 * 远程设备：把 dsh-bridge 的免密 token 变成一次可以直接打开的跳转地址，并在保存前做一次校验。
 *
 * dsh-bridge 的访问门禁有两道入口：
 * - 访问密码 → 浏览器里登录一次，cookie 只对该域名有效；临时隧道换域名后要重新输入；
 * - 免密 token（设置页二维码/「复制链接」里的 `?auth=`）→ 打开即登录，域名变了也能用。
 *
 * 本插件保存第二道的 token，连接时由宿主 302 到 `<设备地址>/?auth=<token>`：
 * 浏览器拿到的仍是远端自己的 cookie，token 不经过页面脚本，也不进 Gist。
 *
 * @module dsh-bridge-tunnel-hub/devices
 */

/** 免密 token 的合法形态：dsh-bridge 生成的 `dsh_<hex>`，或用户自定义的同类串。 */
const TOKEN_PATTERN = /^[A-Za-z0-9_.:-]{8,256}$/

/**
 * 从用户输入里取出免密 token。
 *
 * 接受三种写法：裸 token、带 `?auth=` 的完整链接、粘贴片段里的 `auth=` 参数。
 *
 * @param {string} input 用户粘贴的内容。
 * @returns {string|null} token，取不到时为 null。
 */
export function extractAuthToken(input) {
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (!text) return null
  const matched = /[?&]auth=([^&#\s]+)/i.exec(text)
  if (matched) {
    try {
      const token = decodeURIComponent(matched[1])
      return TOKEN_PATTERN.test(token) ? token : null
    } catch {
      return null
    }
  }
  return TOKEN_PATTERN.test(text) ? text : null
}

/**
 * 组装带免密 token 的跳转地址。
 *
 * @param {string} baseUrl 设备地址（`scheme://host`）。
 * @param {string} token 免密 token。
 * @returns {string} 可直接打开的地址。
 */
export function buildAuthUrl(baseUrl, token) {
  const url = new URL(baseUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http/https 的设备地址')
  }
  url.hash = ''
  url.search = ''
  url.pathname = '/'
  url.searchParams.set('auth', token)
  return url.toString()
}

/**
 * 请求是否是本机直连（没有经过隧道）。
 *
 * 免密 token 只在这种请求上可用：经 cloudflared 或自建隧道转发来的流量也会落在
 * 127.0.0.1，但它带着 `cf-ray` / `cf-connecting-ip` / `x-dsh-internal-tunnel`，
 * 放行等于把邻居的 token 交给任何已登录本机 DSH 的远程访客。
 *
 * @param {import('node:http').IncomingMessage} req 请求对象。
 * @returns {boolean} 是否本机直连。
 */
export function isLoopbackDirect(req) {
  const address = req?.socket?.remoteAddress ?? ''
  const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  if (!loopback) return false
  const headers = req?.headers ?? {}
  return !(headers['cf-ray'] || headers['cf-connecting-ip'] || headers['x-dsh-internal-tunnel'])
}

/**
 * 保存前校验 token：按远端的真实响应判断，而不是只看格式。
 *
 * 通过 `?auth=` 访问根路径，dsh-bridge 接受 token 时会 302 到干净地址并下发 cookie；
 * token 不对时回落登录页（401）；设备没开访问认证时直接 200。
 *
 * @param {object} options 校验参数。
 * @param {string} options.url 设备地址。
 * @param {string} options.token 免密 token。
 * @param {typeof fetch} [options.fetchImpl] 可注入的 fetch。
 * @param {number} [options.timeoutMs] 超时毫秒数。
 * @returns {Promise<{ ok: boolean, protected: boolean|null, reason: string }>} 校验结果。
 */
export async function verifyDeviceToken({ url, token, fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  let target
  try {
    target = buildAuthUrl(url, token)
  } catch (error) {
    return { ok: false, protected: null, reason: error?.message ?? String(error) }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs))
  try {
    const response = await fetchImpl(target, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { accept: 'text/html' },
    })
    if (response.status === 302 || response.status === 301 || response.status === 303 || response.status === 307) {
      return { ok: true, protected: true, reason: '' }
    }
    if (response.status === 401) {
      return { ok: false, protected: true, reason: '免密 token 不正确，或该设备的免密 Token 已重置' }
    }
    if (response.status === 200) {
      return { ok: true, protected: false, reason: '该设备没有开启访问认证，不需要免密 token' }
    }
    return { ok: false, protected: null, reason: `设备返回 HTTP ${response.status}` }
  } catch (error) {
    const aborted = error?.name === 'AbortError'
    return { ok: false, protected: null, reason: aborted ? '连接设备超时' : (error?.message ?? String(error)) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 组装设备面板要展示的一行。
 *
 * @param {object} machine `hub.list()` 里的机器条目。
 * @param {import('./device-store.js').DeviceStore} store 凭据仓库。
 * @param {boolean} localDirect 是否本机直连（决定能否使用免密 token）。
 * @returns {object} 面板数据。
 */
export function toDeviceRow(machine, store, localDirect) {
  return {
    name: machine.name,
    url: machine.url,
    self: Boolean(machine.self),
    reachable: machine.reachable ?? null,
    stale: machine.stale ?? null,
    updatedAt: machine.updatedAt ?? null,
    ageSeconds: machine.ageSeconds ?? null,
    probeError: machine.probeError ?? null,
    tokenConfigured: store.hasToken(machine.name),
    canUseToken: localDirect,
  }
}
