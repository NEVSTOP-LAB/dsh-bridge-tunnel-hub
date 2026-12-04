/**
 * 每台远程设备的免密凭据：本机保存的 dsh-bridge 免密 token。
 *
 * token 不进 Gist、不回传浏览器界面，只在连接时由宿主拼进一次性 302 跳转。
 * 落盘到 `$DSH_HOME/dsh-bridge-tunnel-hub/devices.json`（0600），与 dsh-bridge
 * 自己的 sessions.json 同一保密级别。
 *
 * @module dsh-bridge-tunnel-hub/device-store
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 设备条目的存储键：机器名大小写不敏感。 */
export function deviceKey(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : ''
}

/**
 * 凭据仓库。
 */
export class DeviceStore {
  /**
   * @param {string} filePath 凭据文件路径。
   */
  constructor(filePath) {
    this.filePath = filePath
    this.devices = new Map()
  }

  /** 读取凭据文件；缺失或损坏时按空处理。 */
  async load() {
    this.loaded = this.loaded ?? Promise.resolve().then(() => this.readFile())
    await this.loaded
    return this
  }

  /** 只读一次即缓存，供同步查询前调用。 */
  async ensure() {
    if (!this.loaded) await this.load()
    return this
  }

  /** 实际读取磁盘。 */
  async readFile() {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8'))
      const entries = parsed && typeof parsed === 'object' && parsed.devices && typeof parsed.devices === 'object'
        ? parsed.devices
        : {}
      this.devices = new Map(
        Object.entries(entries)
          .filter(([, value]) => value && typeof value.token === 'string' && value.token.length > 0)
          .map(([key, value]) => [key, {
            token: value.token,
            name: typeof value.name === 'string' ? value.name : key,
            savedAt: typeof value.savedAt === 'string' ? value.savedAt : '',
          }]),
      )
    } catch {
      this.devices = new Map()
    }
    return this
  }

  /** 保存一台设备的 token；同一机器名覆盖旧值。 */
  async setToken(name, token, { savedAt = '' } = {}) {
    const key = deviceKey(name)
    if (!key || !token) throw new Error('机器名与 token 不能为空')
    this.devices.set(key, { token, name, savedAt })
    await this.flush()
    return this.hasToken(name)
  }

  /** 删除一台设备的 token；返回是否真的删掉了。 */
  async clearToken(name) {
    const removed = this.devices.delete(deviceKey(name))
    if (removed) await this.flush()
    return removed
  }

  /** 这台设备是否已保存 token。 */
  hasToken(name) {
    return this.devices.has(deviceKey(name))
  }

  /** 取 token；没有时返回空串。 */
  tokenFor(name) {
    return this.devices.get(deviceKey(name))?.token ?? ''
  }

  /** 已配置 token 的机器名（小写）。 */
  configuredNames() {
    return [...this.devices.keys()]
  }

  /** 原子写入：先写临时文件再改名，权限 0600。 */
  async flush() {
    const directory = dirname(this.filePath)
    await mkdir(directory, { recursive: true })
    const payload = {
      version: 1,
      devices: Object.fromEntries([...this.devices.entries()].map(([key, value]) => [key, value])),
    }
    const temporary = `${this.filePath}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, this.filePath)
  }
}
