/**
 * 界面用的本机 HTTP 路由：状态、日志、立即更新、配置读写。
 *
 * 路由挂在 DSH 自己的 Web 服务上，与界面同源——页面里的 fetch 自带会话，隧道访问也走
 * dsh-bridge 的认证门禁。这里不额外开端口，也不存任何浏览器状态。
 *
 * @module dsh-bridge-tunnel-hub/routes
 */

import {
  buildAuthUrl,
  extractAuthToken,
  isLoopbackDirect as defaultIsLoopbackDirect,
  toDeviceRow,
  verifyDeviceToken,
} from './devices.js'

/** 路由路径。 */
export const ROUTE_PATHS = {
  status: '/__dsh-bridge-tunnel-hub/status',
  logs: '/__dsh-bridge-tunnel-hub/logs',
  publish: '/__dsh-bridge-tunnel-hub/publish',
  config: '/__dsh-bridge-tunnel-hub/config',
  devices: '/__dsh-bridge-tunnel-hub/devices',
  deviceToken: '/__dsh-bridge-tunnel-hub/devices/token',
  deviceOpen: '/__dsh-bridge-tunnel-hub/devices/open',
}

/** 未接入凭据仓库时的空实现：列表可用，写入明确报错。 */
const NO_DEVICE_STORE = {
  hasToken: () => false,
  tokenFor: () => '',
  async setToken() { throw new Error('设备凭据仓库未就绪') },
  async clearToken() { return false },
}

/** 请求体上限：配置字段都很小。 */
const MAX_BODY_BYTES = 64 * 1024

/**
 * 写 JSON 响应。
 *
 * @param {import('node:http').ServerResponse} res 响应对象。
 * @param {number} status HTTP 状态码。
 * @param {unknown} body 响应体。
 */
function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/**
 * 读取并解析 JSON 请求体。
 *
 * @param {import('node:http').IncomingMessage} req 请求对象。
 * @returns {Promise<unknown>} 解析后的值。
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let text = ''
    req.on('data', (chunk) => {
      text += chunk
      if (text.length > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'))
        req.destroy()
      }
    })
    req.on('end', () => {
      if (text.trim().length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** 解析 `?hours=&limit=`。 */
function parseLogQuery(url) {
  const query = new URL(url ?? '/', 'http://localhost').searchParams
  return {
    hours: Number(query.get('hours') ?? NaN),
    limit: Number(query.get('limit') ?? NaN),
  }
}

/**
 * 创建路由处理器。
 *
 * @param {{ hub: import('./hub.js').TunnelHub, logStore: import('./log-store.js').LogStore, getConfigView: () => object, saveConfig: (patch: object) => Promise<object>, log?: (level: string, message: string) => void, deviceStore?: import('./device-store.js').DeviceStore, isLocalDirect?: (req: any) => boolean, fetchImpl?: typeof fetch, now?: () => string }} options 依赖。
 * @returns {Record<keyof typeof ROUTE_PATHS, (req: any, res: any) => Promise<void>>} 处理器。
 */
export function createRouteHandlers({
  hub,
  logStore,
  getConfigView,
  saveConfig,
  log = () => {},
  deviceStore = NO_DEVICE_STORE,
  isLocalDirect = defaultIsLoopbackDirect,
  fetchImpl = globalThis.fetch,
  now = () => new Date().toISOString(),
}) {
  async function status(req, res) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const status = await hub.self()
      sendJson(res, 200, { ok: true, status, config: getConfigView() })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  }

  async function logs(req, res) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const { hours, limit } = parseLogQuery(req.url)
      const entries = await logStore.readRecent({ hours, limit })
      sendJson(res, 200, {
        ok: true,
        hours: Number.isFinite(hours) && hours > 0 ? hours : 24,
        entries,
        total: entries.length,
      })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  }

  async function publish(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      log('info', '界面请求立即更新')
      const result = await hub.publishNow()
      sendJson(res, result.ok === false ? 409 : 200, { ok: result.ok !== false, result })
    } catch (error) {
      const message = error?.message ?? String(error)
      log('error', `界面立即更新失败：${message}`)
      sendJson(res, 500, { ok: false, error: message })
    }
  }

  async function config(req, res) {
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, config: getConfigView() })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const patch = await readJsonBody(req)
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        sendJson(res, 400, { ok: false, error: '配置必须是对象' })
        return
      }
      const saved = await saveConfig(patch)
      log('info', `界面保存配置：${Object.keys(patch).join(', ') || '（无变化）'}`)
      sendJson(res, 200, { ok: true, config: saved, restarting: true })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /** 解析查询串。 */
  function readQuery(req) {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  }

  /** 按机器名（大小写不敏感）在汇总里找一台设备；顺带复用一次 list 结果。 */
  async function resolveMachine(name) {
    const wanted = String(name ?? '').trim().toLowerCase()
    if (!wanted) return null
    const data = await hub.list({ probe: false })
    const machine = (data.machines ?? []).find((item) => String(item.name).toLowerCase() === wanted)
    return machine ? { machine, data } : null
  }

  /**
   * GET /devices：设备面板数据（本机 + 汇总里的每台设备 + 是否可免密连接）。
   * 默认顺带探活；`?probe=0` 跳过，供测试与快速刷新使用。
   */
  async function devices(req, res) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const probe = readQuery(req).get('probe') !== '0'
      await deviceStore.ensure()
      const data = await hub.list({ probe })
      const localDirect = Boolean(isLocalDirect(req))
      sendJson(res, 200, {
        ok: true,
        fetchedAt: now(),
        localDirect,
        gist: data.gist ?? null,
        warning: data.warning ?? null,
        heartbeatHours: data.heartbeatHours ?? null,
        machines: (data.machines ?? []).map((machine) => toDeviceRow(machine, deviceStore, localDirect)),
      })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /**
   * POST /devices/token 保存一台设备的免密 token；DELETE 清除。
   *
   * 只在客户端本机直连时可用：token 能让持有者直接进入对端 DSH，不能让经隧道
   * 登录本机的访客取走邻居的凭据。
   */
  async function deviceToken(req, res) {
    if (!isLocalDirect(req)) {
      sendJson(res, 403, { ok: false, error: '免密连接只允许在本机直连时设置' })
      return
    }
    if (req.method === 'DELETE') {
      const name = readQuery(req).get('name') ?? ''
      if (!name.trim()) {
        sendJson(res, 400, { ok: false, error: '缺少设备名' })
        return
      }
      await deviceStore.ensure()
      const removed = await deviceStore.clearToken(name)
      if (removed) log('info', `已清除设备免密 token：${name}`)
      sendJson(res, 200, { ok: true, removed })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonBody(req)
      const name = typeof body?.name === 'string' ? body.name.trim() : ''
      if (!name) {
        sendJson(res, 400, { ok: false, error: '缺少设备名' })
        return
      }
      const token = extractAuthToken(body?.secret)
      if (!token) {
        sendJson(res, 400, { ok: false, error: '没能从输入里识别出免密 token：请粘贴该设备的免密链接，或 dsh_ 开头的 token' })
        return
      }
      await deviceStore.ensure()
      const found = await resolveMachine(name)
      if (!found) {
        sendJson(res, 404, { ok: false, error: `汇总里没有名为 ${name} 的设备` })
        return
      }
      if (found.machine.self) {
        sendJson(res, 400, { ok: false, error: '本机不需要免密 token' })
        return
      }
      const verify = await verifyDeviceToken({
        url: found.machine.url,
        token,
        fetchImpl,
        timeoutMs: 8000,
      })
      if (!verify.ok) {
        log('warn', `设备 ${name} 的免密 token 校验失败：${verify.reason}`)
        sendJson(res, 400, { ok: false, error: verify.reason })
        return
      }
      if (verify.protected === false) {
        sendJson(res, 200, { ok: true, saved: false, warning: verify.reason })
        return
      }
      await deviceStore.setToken(found.machine.name, token, { savedAt: now() })
      log('info', `已保存设备 ${found.machine.name} 的免密 token`)
      sendJson(res, 200, { ok: true, saved: true, name: found.machine.name })
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /**
   * GET /devices/open?name=…：302 到设备地址；有免密 token 时带上 `?auth=`。
   *
   * 跳转由浏览器完成，远端据此下发自己的会话 cookie；token 不进客户端脚本，
   * 也不会进入地址栏历史（远端收到后立刻 302 回干净地址）。
   */
  async function deviceOpen(req, res) {
    if (!isLocalDirect(req)) {
      sendJson(res, 403, { ok: false, error: '免密连接只允许在本机直连时使用' })
      return
    }
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const name = readQuery(req).get('name') ?? ''
      await deviceStore.ensure()
      const found = await resolveMachine(name)
      if (!found) {
        sendJson(res, 404, { ok: false, error: `汇总里没有名为 ${name} 的设备` })
        return
      }
      const token = deviceStore.tokenFor(found.machine.name)
      let location
      try {
        location = token ? buildAuthUrl(found.machine.url, token) : new URL('/', found.machine.url).toString()
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error?.message ?? String(error) })
        return
      }
      log('info', `连接设备 ${found.machine.name}（${token ? '免密' : '需登录'}）`)
      res.writeHead(302, { location, 'cache-control': 'no-store' })
      res.end()
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  }

  return { status, logs, publish, config, devices, deviceToken, deviceOpen }
}
