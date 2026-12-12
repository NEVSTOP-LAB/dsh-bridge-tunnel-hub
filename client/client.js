/**
 * 设置页的浏览器半边：状态、立即更新、配置、最近 24 小时日志。
 *
 * 页面数据全部来自同源的 Host 路由（`/__dsh-bridge-tunnel-hub/*`），不读浏览器存储，
 * 也不依赖其它插件。
 */
window.__ModuleLoader__.load({
  id: 'dsh-bridge-tunnel-hub',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const LOCALE_NS = 'bridgeTunnelHub'
    const API = {
      status: '/__dsh-bridge-tunnel-hub/status',
      logs: '/__dsh-bridge-tunnel-hub/logs',
      publish: '/__dsh-bridge-tunnel-hub/publish',
      config: '/__dsh-bridge-tunnel-hub/config',
      devices: '/__dsh-bridge-tunnel-hub/devices',
      deviceToken: '/__dsh-bridge-tunnel-hub/devices/token',
      deviceOpen: '/__dsh-bridge-tunnel-hub/devices/open',
    }
    const PANEL_ID = 'bridge-tunnel-hub-devices'
    const LOG_HOURS = 24
    const REFRESH_MS = 15000
    /** 设备探活会打到公网，刷新间隔比状态/日志长。 */
    const DEVICES_REFRESH_MS = 60000

    // 页面缓存：再次进入先显示上次的数据，刷新结果覆盖它，避免每次都是空白等待。
    const cache = { devices: null, status: null, config: null, form: null, logs: [] }

    const PLUGIN_PACKAGE = 'dsh-bridge-tunnel-hub'
    const PLUGIN_REPO = 'NEVSTOP-LAB/dsh-bridge-tunnel-hub'
    const PLUGIN_GIT_SPEC = 'git+https://github.com/NEVSTOP-LAB/dsh-bridge-tunnel-hub.git'

    /** 宿主插件管理接口；没注入时更新检查只显示版本与结果。 */
    let pluginManagerApi = null

    /** `v1.2.3` → [1,2,3]；不是三段版本时返回 null。 */
    function parseSemver(value) {
      const text = typeof value === 'string' ? value.trim() : ''
      const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text)
      return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])]
    }

    function compareSemver(left, right) {
      if (left === null) return -1
      if (right === null) return 1
      for (let index = 0; index < 3; index += 1) {
        if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
      }
      return 0
    }

    /** 宿主接口把每次调用包成 `{ ok, value }`；失败按 error.message 抛出。 */
    function unwrapRemoteResult(answer) {
      if (answer === null || typeof answer !== 'object' || !('ok' in answer)) return answer
      if (answer.ok === true) return answer.value
      const error = answer.error
      const message = error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message.trim() : ''
      throw new Error(message === '' ? 'update failed' : message)
    }

    /** 从 tags/releases 里挑出版本号最高的一个：tags 取 name，releases 取 tag_name 并跳过草稿。 */
    function newestVersionName(items, pick) {
      const names = Array.isArray(items)
        ? items.map((item) => (item !== null && item !== undefined ? pick(item) : '')).filter((name) => typeof name === 'string' && parseSemver(name) !== null)
        : []
      names.sort((left, right) => compareSemver(parseSemver(right), parseSemver(left)))
      return names.length > 0 ? names[0] : ''
    }

    /** 把 `{tag}` 这类占位符替换成实际值。 */
    function fill(template, vars) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (vars && vars[key] !== undefined ? String(vars[key]) : match))
    }

    const zh = {
      title: '隧道地址汇总',
      intro: '把本机 dsh-bridge 的公网隧道地址写进一个 Gist，并在这里手动刷新、改配置、看运行日志。',
      status: '当前状态',
      machine: '机器名',
      address: '公网地址',
      lastPublish: '最近一次上报',
      nextHeartbeat: '下次整点刷新',
      lastError: '最近错误',
      gist: '汇总 Gist',
      openGist: '打开 Gist',
      none: '（无）',
      publishNow: '立即更新',
      publishing: '正在更新…',
      refresh: '刷新',
      published: '已提交更新',
      config: '配置',
      configHint: '保存后插件会按新配置重新加载；token 留空表示继续使用本机 gh 登录。',
      save: '保存配置',
      saving: '正在保存…',
      saved: '已保存，插件正在重新加载',
      tokenConfigured: '已设置（留空保持不变）',
      tokenHint: '留空时使用本机 gh 登录；多台机器写同一个 Gist 需同一账号的 token',
      logs: '运行日志（最近 24 小时）',
      logsHint: '只显示最近 24 小时；日志文件按大小轮转，不会无限增长。',
      logsEmpty: '最近 24 小时没有日志',
      logFile: '日志文件',
      secondsAgo: '{n} 秒前',
      minutesAgo: '{n} 分钟前',
      hoursAgo: '{n} 小时前',
      daysAgo: '{n} 天前',
      loadFailed: '读取失败：',
      missingHost: '本机 Host 路由未就绪，稍后刷新重试。',
      field_machineName: '机器名',
      field_gistUrl: 'Gist 链接',
      field_gistId: 'Gist ID',
      field_token: 'GitHub token',
      field_heartbeatHours: '整点刷新间隔（小时，0 关闭）',
      field_scanIntervalSec: '扫描间隔（秒）',
      field_probeTimeoutMs: '探活超时（毫秒）',
      field_autoPublish: '自动上报',
      field_manualUrl: '手动地址（兜底）',
      field_logPath: 'cloudflared 日志路径',
      field_bridgeConfigPath: 'dsh-bridge 配置路径',
      field_autoRegisterHostname: '自动登记主机名来源',
      field_bridgePort: 'dsh-bridge 端口（0 = 3082）',
      originRow: '主机名来源',
      originRegistered: '已登记 {origin}',
      originPending: '未登记（等待 dsh-bridge 可访问）',
      originOff: '已关闭',
      navDevices: '设备',
      updateUnknown: '版本未知',
      updateCheck: '检查更新',
      updateChecking: '检查中…',
      updateUpToDate: '已是最新',
      updateAvailable: '有新版 {tag}',
      updateApplyRelease: '更新到 release {tag}',
      updateApplyTag: '更新到 tag {tag}',
      updateApplyVersion: '更新到 {tag}',
      updatePartRelease: 'release {tag}',
      updatePartTag: 'tag {tag}',
      updateUpdating: '更新中…',
      updateInstalled: '已装 {tag}，刷新生效',
      updateFailed: '检查失败',
      updateManual: '宿主未提供安装接口',
      updateNoTag: '没有可用版本',
      devicesIntro: '上面是汇总里的远程设备，点「连接」在新窗口打开它；下面这台机器的隧道状态、配置与运行日志都放在这里。',
      localSection: '本机',
      remoteSection: '远程设备',
      openLocal: '打开本机',
      devicesEmpty: '汇总里还没有其它机器：等另一台机器上报后会自动出现。',
      devicesWarning: '读取汇总失败：',
      lastSeen: '上次在线',
      neverSeen: '未记录',
      online: '在线',
      offline: '离线',
      unknownState: '未探活',
      staleHint: '可能离线',
      probeFailed: '探活失败：{reason}',
      connect: '连接',
      tokenSet: '已免密',
      tokenSetHint: '已保存免密 token，点「连接」直接进入；可以重新设置或清除。',
      setToken: '免密…',
      tokenTitle: '粘贴「{name}」的免密链接',
      tokenHint: '在该设备的 dsh-bridge 设置页复制「免密链接」（含 ?auth=），或直接粘贴 dsh_ 开头的 token。只保存在本机，不进 Gist，也不回传到页面。',
      tokenPlaceholder: 'https://xxx.trycloudflare.com/?auth=dsh_…',
      saveToken: '保存并校验',
      clearToken: '清除免密',
      tokenSaved: '已保存，之后点「连接」即可免密进入',
      tokenCleared: '已清除免密 token',
      tokenNotNeeded: '该设备没有开启访问认证，不需要免密 token',
      localOnlyHint: '免密连接只能在本机直连时设置；经隧道访问时点「连接」只会打开登录页。',
      refreshing: '正在刷新…',
    }

    const en = {
      title: 'Bridge tunnel hub',
      intro: "Publishes this machine's dsh-bridge tunnel address into a gist; refresh, reconfigure and read logs here.",
      status: 'Status',
      machine: 'Machine',
      address: 'Public address',
      lastPublish: 'Last publish',
      nextHeartbeat: 'Next hourly refresh',
      lastError: 'Last error',
      gist: 'Registry gist',
      openGist: 'Open gist',
      none: '(none)',
      publishNow: 'Publish now',
      publishing: 'Publishing…',
      refresh: 'Refresh',
      published: 'Update submitted',
      config: 'Configuration',
      configHint: 'Saving reloads the plugin with the new configuration; leave the token empty to keep using the local gh login.',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved; the plugin is reloading',
      tokenConfigured: 'Configured (leave empty to keep)',
      tokenHint: 'Leave empty to use the local gh login; every machine writing one gist needs a token of the same account',
      logs: 'Logs (last 24 hours)',
      logsHint: 'Only the last 24 hours are shown. The log file rotates by size and never grows without bound.',
      logsEmpty: 'No log entries in the last 24 hours',
      logFile: 'Log file',
      secondsAgo: '{n}s ago',
      minutesAgo: '{n}m ago',
      hoursAgo: '{n}h ago',
      daysAgo: '{n}d ago',
      loadFailed: 'Load failed: ',
      missingHost: 'Host routes are not ready yet; refresh later.',
      field_machineName: 'Machine name',
      field_gistUrl: 'Gist URL',
      field_gistId: 'Gist ID',
      field_token: 'GitHub token',
      field_heartbeatHours: 'Hourly refresh interval (hours, 0 disables)',
      field_scanIntervalSec: 'Scan interval (seconds)',
      field_probeTimeoutMs: 'Probe timeout (ms)',
      field_autoPublish: 'Auto publish',
      field_manualUrl: 'Manual address (fallback)',
      field_logPath: 'cloudflared log path',
      field_bridgeConfigPath: 'dsh-bridge config path',
      field_autoRegisterHostname: 'Auto-register hostname origin',
      field_bridgePort: 'dsh-bridge port (0 = 3082)',
      originRow: 'Hostname origin',
      originRegistered: 'Registered {origin}',
      originPending: 'Not registered yet (waiting for dsh-bridge)',
      originOff: 'Off',
      navDevices: 'Devices',
      updateUnknown: 'version unknown',
      updateCheck: 'Check',
      updateChecking: 'checking…',
      updateUpToDate: 'up to date',
      updateAvailable: 'new {tag}',
      updateApplyRelease: 'Update to release {tag}',
      updateApplyTag: 'Update to tag {tag}',
      updateApplyVersion: 'Update to {tag}',
      updatePartRelease: 'release {tag}',
      updatePartTag: 'tag {tag}',
      updateUpdating: 'updating…',
      updateInstalled: 'installed {tag}, refresh to apply',
      updateFailed: 'check failed',
      updateManual: 'host exposes no install API',
      updateNoTag: 'no version available',
      devicesIntro: 'Remote devices from the registry are listed above; Connect opens one in a new window. This machine\'s tunnel status, configuration and logs are below.',
      localSection: 'This machine',
      remoteSection: 'Remote devices',
      openLocal: 'Open this machine',
      devicesEmpty: 'No other machine in the registry yet; it appears after that machine publishes.',
      devicesWarning: 'Registry read failed: ',
      lastSeen: 'Last seen',
      neverSeen: 'not recorded',
      online: 'online',
      offline: 'offline',
      unknownState: 'not probed',
      staleHint: 'may be offline',
      probeFailed: 'probe failed: {reason}',
      connect: 'Connect',
      tokenSet: 'Passwordless',
      tokenSetHint: 'A passwordless token is saved; Connect enters directly. You can replace or clear it.',
      setToken: 'Token…',
      tokenTitle: 'Paste the passwordless link for "{name}"',
      tokenHint: 'Copy the passwordless link (with ?auth=) from that device\'s dsh-bridge settings, or paste the dsh_ token itself. Stored only on this machine, never in the gist or the page.',
      tokenPlaceholder: 'https://xxx.trycloudflare.com/?auth=dsh_…',
      saveToken: 'Save and verify',
      clearToken: 'Clear token',
      tokenSaved: 'Saved; Connect now enters without a password',
      tokenCleared: 'Passwordless token cleared',
      tokenNotNeeded: 'That device has access authentication off; no token is needed',
      localOnlyHint: 'Passwordless tokens can only be saved from this machine directly; over the tunnel Connect just opens the login page.',
      refreshing: 'Refreshing…',
    }

    const FIELD_ORDER = [
      'machineName', 'gistUrl', 'gistId', 'token',
      'heartbeatHours', 'scanIntervalSec', 'probeTimeoutMs', 'autoPublish',
      'autoRegisterHostname', 'bridgePort',
      'manualUrl', 'logPath', 'bridgeConfigPath',
    ]
    const NUMBER_FIELDS = new Set(['heartbeatHours', 'scanIntervalSec', 'probeTimeoutMs', 'bridgePort'])
    const BOOLEAN_FIELDS = new Set(['autoPublish', 'autoRegisterHostname'])

    async function api(path, options) {
      const response = await fetch(path, {
        headers: { 'content-type': 'application/json' },
        ...options,
      })
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (!response.ok || !body || body.ok === false) {
        throw new Error((body && body.error) || `HTTP ${response.status}`)
      }
      return body
    }

    function pad(value) {
      return String(value).padStart(2, '0')
    }

    function formatTime(iso) {
      if (!iso) return ''
      const at = new Date(iso)
      if (Number.isNaN(at.getTime())) return iso
      return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
    }

    function formatAge(iso, t) {
      if (!iso) return ''
      const at = Date.parse(iso)
      if (!Number.isFinite(at)) return ''
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
      if (seconds < 60) return t('secondsAgo').replace('{n}', String(seconds))
      const minutes = Math.round(seconds / 60)
      if (minutes < 60) return t('minutesAgo').replace('{n}', String(minutes))
      const hours = Math.round(minutes / 60)
      if (hours < 48) return t('hoursAgo').replace('{n}', String(hours))
      return t('daysAgo').replace('{n}', String(Math.round(hours / 24)))
    }

    const styles = {
      page: {
        display: 'flex',
        flexDirection: 'column',
        gap: 20,
        padding: '8px 4px 32px',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
      },
      // 主面板由宿主给高度，但不会替页面滚动；页面自己当滚动容器，否则窄窗口下超出部分看不到。
      pageScroll: {
        display: 'flex',
        flexDirection: 'column',
        gap: 20,
        padding: '8px 4px 32px',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        height: '100%',
        minHeight: 0,
        overflowY: 'auto',
        boxSizing: 'border-box',
      },
      intro: {
        color: 'var(--dsw-alias-label-secondary)',
        lineHeight: 1.6,
        maxWidth: 720,
      },
      card: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 10,
        background: 'var(--dsw-alias-bg-layer-1)',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      },
      // 左列放状态与配置、右列放日志；窄了自动上下（布局由注入的样式表按容器宽度切换）。
      column: {
        display: 'flex',
        flexDirection: 'column',
        gap: 20,
        minHeight: 0,
      },
      sectionTitle: {
        fontSize: 13,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
      },
      row: {
        display: 'grid',
        gridTemplateColumns: '132px 1fr',
        gap: 12,
        alignItems: 'baseline',
      },
      label: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
      value: { wordBreak: 'break-all', lineHeight: 1.5 },
      actions: { display: 'flex', gap: 8, flexWrap: 'wrap' },
      button: {
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 6,
        padding: '5px 14px',
        fontSize: 12,
        cursor: 'pointer',
      },
      primaryButton: {
        border: '1px solid var(--dsw-alias-brand-primary)',
        background: 'var(--dsw-alias-brand-primary)',
        color: '#fff',
        borderRadius: 6,
        padding: '5px 14px',
        fontSize: 12,
        cursor: 'pointer',
      },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 6,
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        padding: '5px 8px',
        fontSize: 12,
      },
      hint: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, lineHeight: 1.5 },
      versionBadge: { display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
      versionText: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
      versionButton: {
        border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 6,
        padding: '3px 9px',
        fontSize: 11,
        cursor: 'pointer',
      },
      message: { fontSize: 12, lineHeight: 1.5 },
      logs: {
        margin: 0,
        padding: 0,
        listStyle: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        minHeight: 0,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11,
      },
      logRow: { display: 'grid', gridTemplateColumns: '132px 48px 1fr', gap: 8, lineHeight: 1.5 },
      logTime: { color: 'var(--dsw-alias-label-secondary)' },
      levelInfo: { color: 'var(--dsw-alias-state-success-primary)' },
      levelWarn: { color: 'var(--dsw-alias-state-warn-primary)' },
      levelError: { color: 'var(--dsw-alias-state-error-primary)' },
      link: { color: 'var(--dsw-alias-brand-primary)', textDecoration: 'none' },
    }

    function levelStyle(level) {
      if (level === 'warn') return styles.levelWarn
      if (level === 'error') return styles.levelError
      return styles.levelInfo
    }

    function ValueRow({ label, children }) {
      return h('div', { style: styles.row },
        h('div', { style: styles.label }, label),
        h('div', { style: styles.value }, children))
    }

    /**
     * 表单初值：配置里没写 Gist 时回填当前实际生效的登记。
     *
     * Gist 一般由插件首次上报时自动创建并记在本机状态里，配置项一直是空的；表单如果只读配置，
     * 用户就会看到「Gist 链接 / Gist ID」两栏空白，像是配置丢了。
     *
     * @param {object} config 配置视图。
     * @param {object} [status] 状态视图，取其中的 gist（id/url）。
     * @returns {Record<string, string|boolean>} 表单初值。
     */
    function formFrom(config, status) {
      const form = {}
      for (const key of FIELD_ORDER) form[key] = config[key] === undefined ? '' : String(config[key])
      const effective = (status && status.gist) || {}
      if (!form.gistId && effective.id) form.gistId = String(effective.id)
      if (!form.gistUrl && effective.url) form.gistUrl = String(effective.url)
      // 机器名留空表示自动取主机名；表单直接显示当前生效的名字，用户看得见、也能改。
      if (!form.machineName && status && status.machine && status.machine.name) {
        form.machineName = String(status.machine.name)
      }
      form.autoPublish = config.autoPublish !== false
      form.autoRegisterHostname = config.autoRegisterHostname !== false
      return form
    }

    function SettingsPage(_props) {
      const t = _props && typeof _props.t === 'function' ? _props.t : (key) => key
      const signal = (_props && Number.isFinite(_props.signal)) ? _props.signal : 0

      const [status, setStatus] = useState(cache.status)
      const [config, setConfig] = useState(cache.config)
      const [form, setForm] = useState(cache.form)
      const [logs, setLogs] = useState(cache.logs)
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(null)

      const loadStatus = useCallback(async () => {
        try {
          const data = await api(API.status)
          cache.status = data.status
          cache.config = data.config
          setStatus(data.status)
          setConfig(data.config)
          setForm((current) => {
            const next = current ?? formFrom(data.config, data.status)
            cache.form = next
            return next
          })
        } catch (error) {
          setMessage({ kind: 'error', text: t('loadFailed') + (error && error.message ? error.message : String(error)) })
        }
      }, [t])

      const loadLogs = useCallback(async () => {
        try {
          const data = await api(`${API.logs}?hours=${LOG_HOURS}&limit=300`)
          cache.logs = Array.isArray(data.entries) ? data.entries : []
          setLogs(cache.logs)
        } catch {
          // 日志读取失败不打断页面
        }
      }, [])

      useEffect(() => {
        void loadStatus()
        void loadLogs()
      }, [loadStatus, loadLogs, signal])

      useEffect(() => {
        const timer = setInterval(() => {
          void loadStatus()
          void loadLogs()
        }, REFRESH_MS)
        return () => clearInterval(timer)
      }, [loadStatus, loadLogs])

      const publishNow = useCallback(async () => {
        setBusy('publish')
        setMessage(null)
        try {
          await api(API.publish, { method: 'POST', body: '{}' })
          setMessage({ kind: 'ok', text: t('published') })
          await loadStatus()
          await loadLogs()
        } catch (error) {
          setMessage({ kind: 'error', text: t('loadFailed') + (error && error.message ? error.message : String(error)) })
        } finally {
          setBusy('')
        }
      }, [loadStatus, loadLogs, t])

      const saveConfig = useCallback(async () => {
        if (!form) return
        setBusy('save')
        setMessage(null)
        const patch = {}
        for (const key of FIELD_ORDER) {
          if (key === 'token' && form.token === '' && config && config.tokenConfigured) continue
          if (key === 'token' && form.token === '') continue
          if (BOOLEAN_FIELDS.has(key)) patch[key] = Boolean(form[key])
          else if (NUMBER_FIELDS.has(key)) {
            const parsed = Number(form[key])
            if (Number.isFinite(parsed)) patch[key] = parsed
          } else if (form[key] !== '') patch[key] = form[key]
          else patch[key] = ''
        }
        try {
          await api(API.config, { method: 'POST', body: JSON.stringify(patch) })
          setMessage({ kind: 'ok', text: t('saved') })
          setTimeout(() => { void loadStatus() }, 1500)
        } catch (error) {
          setMessage({ kind: 'error', text: t('loadFailed') + (error && error.message ? error.message : String(error)) })
        } finally {
          setBusy('')
        }
      }, [form, config, loadStatus, t])

      if (!status || !form) {
        return h('div', { style: styles.page },
          h('div', { style: styles.sectionTitle }, t('title')),
          h('div', { style: styles.intro }, message ? message.text : t('missingHost')))
      }

      const tunnel = status.tunnel || {}
      const publish = status.publish || {}
      const heartbeat = status.heartbeat || {}
      const gist = status.gist || {}
      const origin = status.origin || {}
      const originText = origin.enabled === false
        ? t('originOff')
        : (origin.registered && origin.desired
            ? t('originRegistered').replace('{origin}', origin.desired)
            : (origin.error ? `${t('originPending')}：${origin.error}` : t('originPending')))

      return h('div', { className: 'dsh-hub-page', style: styles.page },
        h('div', { style: styles.sectionTitle }, t('title')),
        h('div', { style: styles.intro }, t('intro')),

        h('div', { className: 'dsh-hub-split' },
          h('div', { className: 'dsh-hub-col' },
        h('div', { style: styles.card },
          h('div', { style: styles.sectionTitle }, t('status')),
          h(ValueRow, { label: t('machine') }, (status.machine && status.machine.name) || ''),
          h(ValueRow, { label: t('address') },
            tunnel.url
              ? h('a', { href: tunnel.url, target: '_blank', rel: 'noreferrer', style: styles.link }, tunnel.url)
              : t('none')),
          h(ValueRow, { label: t('lastPublish') },
            publish.ok
              ? `${formatTime(publish.at)}（${formatAge(publish.at, t)}）`
              : (publish.error || t('none'))),
          h(ValueRow, { label: t('nextHeartbeat') }, heartbeat.nextAt ? formatTime(heartbeat.nextAt) : t('none')),
          publish.error ? h(ValueRow, { label: t('lastError') }, h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, publish.error)) : null,
          h(ValueRow, { label: t('gist') },
            gist.url
              ? h('a', { href: gist.url, target: '_blank', rel: 'noreferrer', style: styles.link }, gist.id || t('openGist'))
              : t('none')),
          h(ValueRow, { label: t('originRow') },
            h('span', { style: (!origin.registered && origin.enabled !== false) ? { color: 'var(--dsw-alias-state-error-primary)' } : null }, originText)),
          h('div', { style: styles.actions },
            h('button', {
              type: 'button',
              style: styles.primaryButton,
              disabled: busy === 'publish',
              onClick: () => { void publishNow() },
            }, busy === 'publish' ? t('publishing') : t('publishNow')),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: busy !== '',
              onClick: () => { void loadStatus(); void loadLogs() },
            }, t('refresh'))),
          message ? h('div', { style: { ...styles.message, color: message.kind === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)' } }, message.text) : null),

        h('div', { style: styles.card },
          h('div', { style: styles.sectionTitle }, t('config')),
          h('div', { style: styles.hint }, t('configHint')),
          ...FIELD_ORDER.map((key) => {
            const value = form[key]
            if (BOOLEAN_FIELDS.has(key)) {
              return h('label', { key, style: { ...styles.row, cursor: 'pointer' } },
                h('span', { style: styles.label }, t('field_' + key)),
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(value),
                  onChange: (event) => setForm((current) => ({ ...current, [key]: event.target.checked })),
                }))
            }
            const isNumber = NUMBER_FIELDS.has(key)
            const placeholder = key === 'token' && config && config.tokenConfigured ? t('tokenConfigured') : ''
            return h('label', { key, style: styles.row },
              h('span', { style: styles.label }, t('field_' + key)),
              h('span', null,
                h('input', {
                  style: styles.input,
                  type: key === 'token' ? 'password' : (isNumber ? 'number' : 'text'),
                  value: value,
                  placeholder,
                  onChange: (event) => setForm((current) => ({ ...current, [key]: event.target.value })),
                }),
                key === 'token' ? h('div', { style: styles.hint }, t('tokenHint')) : null))
          }),
          h('div', { style: styles.actions },
            h('button', {
              type: 'button',
              style: styles.primaryButton,
              disabled: busy === 'save',
              onClick: () => { void saveConfig() },
            }, busy === 'save' ? t('saving') : t('save')))),

        ),

          h('div', { className: 'dsh-hub-col' },
        h('div', { className: 'dsh-hub-logcard', style: styles.card },
          h('div', { style: styles.sectionTitle }, t('logs')),
          h('div', { style: styles.hint }, t('logsHint')),
          logs.length === 0
            ? h('div', { style: styles.hint }, t('logsEmpty'))
            : h('ul', { className: 'dsh-hub-loglist', style: styles.logs }, ...logs.map((entry, index) => h('li', {
                key: `${entry.t}-${index}`,
                style: styles.logRow,
              },
              h('span', { style: styles.logTime }, formatTime(entry.t)),
              h('span', { style: levelStyle(entry.level) }, entry.level),
              h('span', null, entry.msg)))),
          (status.files && status.files.logs)
            ? h('div', { style: styles.hint }, `${t('logFile')}: ${status.files.logs}`)
            : null))))
    }

    const deviceStyles = {
      // 远程设备横向紧凑排开：每张卡固定宽度，多了就换行，位置依次是 1、2、3、4…
      list: { display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'stretch' },
      row: {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        flex: '0 1 250px',
        minWidth: 210,
        padding: '10px 12px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      rowMain: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 },
      name: { fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      meta: { color: 'var(--dsw-alias-label-secondary)', fontSize: 11, lineHeight: 1.5, wordBreak: 'break-all' },
      badge: { fontSize: 11, padding: '1px 7px', borderRadius: 999, border: '1px solid currentColor', lineHeight: 1.6 },
      badgeOn: { color: 'var(--dsw-alias-state-success-primary)' },
      badgeOff: { color: 'var(--dsw-alias-state-error-primary)' },
      badgeUnknown: { color: 'var(--dsw-alias-label-secondary)' },
      divider: { height: 1, background: 'var(--dsw-alias-border-l1)', margin: '4px 0' },
      sectionTitle: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 4 },
      editBox: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        border: '1px dashed var(--dsw-alias-border-l2)',
        borderRadius: 8,
      },
    }

    /**
     * 顶部版本与更新：显示当前版本，旁边一个检查按钮；查到新版时给出更新入口。
     *
     * 与 dsh-nevstop-lab-flavor 同一套做法：`remote.pluginManager` 读当前版本，GitHub 的
     * tags/releases 比版本，`installBundle('git+…#tag')` 升级。
     */
    function VersionBadge({ t }) {
      const [current, setCurrent] = useState('')
      const [latestTag, setLatestTag] = useState('')
      const [latestRelease, setLatestRelease] = useState('')
      const [installedTag, setInstalledTag] = useState('')
      const [status, setStatus] = useState('idle')
      const [detail, setDetail] = useState('')

      useEffect(() => {
        let alive = true
        const read = async () => {
          const api = pluginManagerApi
          if (!api || typeof api.listBundles !== 'function') return
          try {
            const bundles = unwrapRemoteResult(await api.listBundles())
            if (!alive || !Array.isArray(bundles)) return
            const hit = bundles.find((item) => item && item.name === PLUGIN_PACKAGE)
            if (hit && typeof hit.version === 'string' && hit.version !== '') setCurrent(hit.version)
          } catch {
            // 清单不可用时保持空值，显示「版本未知」。
          }
        }
        void read()
        return () => { alive = false }
      }, [])

      const newer = (tag) => current !== '' && tag !== '' && compareSemver(parseSemver(tag), parseSemver(current)) > 0
      const tagNewer = newer(latestTag)
      const releaseNewer = newer(latestRelease)
      const same = latestTag !== '' && latestRelease !== '' && compareSemver(parseSemver(latestTag), parseSemver(latestRelease)) === 0

      const check = async () => {
        setStatus('checking')
        setDetail('')
        const read = async (path, pick) => {
          try {
            const response = await fetch('https://api.github.com/repos/' + PLUGIN_REPO + path, {
              headers: { accept: 'application/vnd.github+json' },
            })
            if (!response.ok) return { name: '', reason: 'HTTP ' + String(response.status) }
            return { name: newestVersionName(await response.json(), pick), reason: '' }
          } catch (error) {
            return { name: '', reason: error && error.message ? error.message : String(error) }
          }
        }
        const [tagRead, releaseRead] = await Promise.all([
          read('/tags?per_page=100', (item) => item.name),
          read('/releases?per_page=60', (item) => (item.draft === true ? '' : item.tag_name)),
        ])
        if (tagRead.name === '' && releaseRead.name === '') {
          setStatus('failed')
          setDetail(releaseRead.reason || tagRead.reason || t('updateNoTag'))
          return
        }
        setLatestTag(tagRead.name)
        setLatestRelease(releaseRead.name)
        const ahead = (tagRead.name !== '' && compareSemver(parseSemver(tagRead.name), parseSemver(current)) > 0)
          || (releaseRead.name !== '' && compareSemver(parseSemver(releaseRead.name), parseSemver(current)) > 0)
        setStatus(ahead ? 'newer' : 'current')
      }

      const apply = async (target) => {
        const api = pluginManagerApi
        if (!api || typeof api.installBundle !== 'function') {
          setStatus('failed')
          setDetail(t('updateManual'))
          return
        }
        if (target === '') {
          setStatus('failed')
          setDetail(t('updateNoTag'))
          return
        }
        setStatus('updating')
        setDetail('')
        try {
          unwrapRemoteResult(await api.installBundle(PLUGIN_GIT_SPEC + '#' + target, { enabled: true }))
          setInstalledTag(target)
          setStatus('installed')
          setDetail(target)
        } catch (error) {
          setStatus('failed')
          setDetail(error && error.message ? error.message : String(error))
        }
      }

      // 可更新时给两个入口：release（稳定）与 tag（补丁可能只打 tag 不发 release）；两者同号时只给一个。
      const options = []
      if (same) {
        if (tagNewer || releaseNewer) options.push({ tag: latestTag, label: fill(t('updateApplyVersion'), { tag: latestTag }) })
      } else {
        if (releaseNewer) options.push({ tag: latestRelease, label: fill(t('updateApplyRelease'), { tag: latestRelease }) })
        if (tagNewer) options.push({ tag: latestTag, label: fill(t('updateApplyTag'), { tag: latestTag }) })
      }
      const newerParts = []
      if (same) {
        if (tagNewer || releaseNewer) newerParts.push(latestTag)
      } else {
        if (releaseNewer) newerParts.push(fill(t('updatePartRelease'), { tag: latestRelease }))
        if (tagNewer) newerParts.push(fill(t('updatePartTag'), { tag: latestTag }))
      }
      const available = newerParts.join('、')
      const base = current === '' ? t('updateUnknown') : 'v' + current
      const label = status === 'checking' ? base + ' · ' + t('updateChecking')
        : status === 'updating' ? base + ' · ' + t('updateUpdating')
          : status === 'current' ? base + ' · ' + t('updateUpToDate')
            : status === 'installed' ? fill(t('updateInstalled'), { tag: installedTag })
              : status === 'failed' ? base + ' · ' + t('updateFailed')
                : available !== '' ? base + ' · ' + fill(t('updateAvailable'), { tag: available })
                  : base
      const busy = status === 'checking' || status === 'updating'
      const showOptions = status !== 'installed' && !busy && options.length > 0

      return h('span', { style: styles.versionBadge },
        h('span', { style: styles.versionText, title: detail === '' ? label : label + '\n' + detail }, label),
        h('button', {
          type: 'button',
          style: styles.versionButton,
          disabled: busy,
          onClick: () => { void check() },
        }, t('updateCheck')),
        showOptions
          ? options.map((option, index) => h('button', {
              key: 'update-option-' + index,
              type: 'button',
              style: styles.versionButton,
              onClick: () => { void apply(option.tag) },
            }, option.label))
          : null)
    }

    function deviceBadge(machine, t) {
      if (machine.stale === true) return { text: `${t('offline')} · ${t('staleHint')}`, style: deviceStyles.badgeOff }
      if (machine.reachable === true) return { text: t('online'), style: deviceStyles.badgeOn }
      if (machine.reachable === false) return { text: t('offline'), style: deviceStyles.badgeOff }
      return { text: t('unknownState'), style: deviceStyles.badgeUnknown }
    }

    function DevicesPanel(_props) {
      const t = _props && typeof _props.t === 'function' ? _props.t : (key) => key
      const [data, setData] = useState(cache.devices)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [note, setNote] = useState(null)
      const [editing, setEditing] = useState('')
      const [draft, setDraft] = useState('')
      const [saving, setSaving] = useState(false)
      const [signal, setSignal] = useState(0)

      const inFlight = useRef(false)

      const load = useCallback(async (probe, { silent = false } = {}) => {
        // 定时刷新可能与挂载/手动刷新撞在一起：同一时刻只留一个请求，避免旧结果覆盖新结果。
        if (inFlight.current) return
        inFlight.current = true
        if (!silent) setBusy(true)
        setError(null)
        try {
          const next = await api(`${API.devices}?probe=${probe ? '1' : '0'}`)
          cache.devices = next
          setData(next)
        } catch (failure) {
          setError(failure && failure.message ? failure.message : String(failure))
        } finally {
          inFlight.current = false
          if (!silent) setBusy(false)
        }
      }, [])

      useEffect(() => { void load(true) }, [load])

      // 在线状态是一次探活的快照：定时重探，一次超时不会让卡片一直挂在「离线」。
      useEffect(() => {
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return
          void load(true, { silent: true })
        }, DEVICES_REFRESH_MS)
        return () => clearInterval(timer)
      }, [load])

      const refreshAll = useCallback(() => {
        setSignal((value) => value + 1)
        void load(true)
      }, [load])

      const machines = (data && Array.isArray(data.machines)) ? data.machines : []
      const remote = machines.filter((machine) => !machine.self)
      const canUseToken = Boolean(data && data.localDirect)

      const connect = useCallback((machine) => {
        const path = (machine.tokenConfigured && canUseToken)
          ? `${API.deviceOpen}?name=${encodeURIComponent(machine.name)}`
          : machine.url
        window.open(path, '_blank', 'noopener')
      }, [canUseToken])

      const saveToken = useCallback(async (machine) => {
        setSaving(true)
        setNote(null)
        try {
          const result = await api(API.deviceToken, {
            method: 'POST',
            body: JSON.stringify({ name: machine.name, secret: draft }),
          })
          setNote({ kind: 'ok', text: result.saved === false ? (result.warning || t('tokenNotNeeded')) : t('tokenSaved') })
          setEditing('')
          setDraft('')
          await load(false)
        } catch (failure) {
          setNote({ kind: 'error', text: failure && failure.message ? failure.message : String(failure) })
        } finally {
          setSaving(false)
        }
      }, [draft, load, t])

      const clearToken = useCallback(async (machine) => {
        setSaving(true)
        setNote(null)
        try {
          await api(`${API.deviceToken}?name=${encodeURIComponent(machine.name)}`, { method: 'DELETE' })
          setNote({ kind: 'ok', text: t('tokenCleared') })
          await load(false)
        } catch (failure) {
          setNote({ kind: 'error', text: failure && failure.message ? failure.message : String(failure) })
        } finally {
          setSaving(false)
        }
      }, [load, t])

      function deviceRow(machine) {
        const badge = deviceBadge(machine, t)
        const editingThis = editing === machine.name
        return h('div', { key: machine.name, style: deviceStyles.row },
          h('div', { style: deviceStyles.name },
            h('span', null, machine.name),
            h('span', { style: { ...deviceStyles.badge, ...badge.style } }, badge.text),
            machine.tokenConfigured ? h('span', { style: { ...deviceStyles.badge, ...deviceStyles.badgeOn } }, t('tokenSet')) : null),
          h('div', { style: deviceStyles.meta },
            machine.updatedAt
              ? `${t('lastSeen')}: ${formatTime(machine.updatedAt)}（${formatAge(machine.updatedAt, t) || t('neverSeen')}）`
              : `${t('lastSeen')}: ${t('neverSeen')}`),
          machine.reachable === false && machine.probeError
            ? h('div', { style: deviceStyles.meta }, fill(t('probeFailed'), { reason: machine.probeError }))
            : null,
          h('div', { style: deviceStyles.meta }, machine.url),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 } },
            h('button', {
              type: 'button',
              style: styles.primaryButton,
              onClick: () => connect(machine),
            }, t('connect')),
            canUseToken
              ? h('button', {
                  type: 'button',
                  style: styles.button,
                  onClick: () => {
                    setEditing(editingThis ? '' : machine.name)
                    setDraft('')
                    setNote(null)
                  },
                }, editingThis ? t('cancel') : t('setToken'))
              : null,
            canUseToken && machine.tokenConfigured
              ? h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: saving,
                  onClick: () => { void clearToken(machine) },
                }, t('clearToken'))
              : null),
          editingThis
            ? h('div', { style: deviceStyles.editBox },
                h('div', { style: styles.label }, t('tokenTitle').replace('{name}', machine.name)),
                h('div', { style: styles.hint }, t('tokenHint')),
                h('input', {
                  style: styles.input,
                  type: 'text',
                  value: draft,
                  placeholder: t('tokenPlaceholder'),
                  onChange: (event) => setDraft(event.target.value),
                }),
                h('div', { style: styles.actions },
                  h('button', {
                    type: 'button',
                    style: styles.primaryButton,
                    disabled: saving || draft.trim() === '',
                    onClick: () => { void saveToken(machine) },
                  }, saving ? t('saving') : t('saveToken'))))
            : null)
      }

      return h('div', { style: styles.pageScroll },
        h('style', null,
          '@keyframes dsh-hub-spin{to{transform:rotate(360deg)}}'
          + '.dsh-hub-spin{animation:dsh-hub-spin .9s linear infinite}'
          + '.dsh-hub-page{container-type:inline-size;container-name:dsh-hub}'
          + '.dsh-hub-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px;align-items:stretch}'
          + '.dsh-hub-col{display:flex;flex-direction:column;gap:20px;min-height:0}'
          + '.dsh-hub-logcard{flex:1 1 auto;min-height:0;overflow:hidden}'
          + '.dsh-hub-loglist{flex:1 1 auto;min-height:0;max-height:calc(100vh - 300px);overflow:auto}'
          + '@container dsh-hub (max-width: 900px){.dsh-hub-split{grid-template-columns:minmax(0,1fr)}}'
          + '@media (max-width: 760px){.dsh-hub-split{grid-template-columns:minmax(0,1fr)}}'),

        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 12 } },
          h('div', { style: styles.sectionTitle }, t('navDevices')),
          h('button', {
            type: 'button',
            style: { ...styles.button, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px' },
            disabled: busy,
            title: t('refresh'),
            onClick: refreshAll,
          },
          h('svg', {
            className: busy ? 'dsh-hub-spin' : '',
            viewBox: '0 0 24 24',
            width: 15,
            height: 15,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            'aria-hidden': true,
          },
          h('path', { d: 'M20 12a8 8 0 1 1-2.34-5.66' }),
          h('path', { d: 'M20 4v5h-5' })),
          h('span', null, busy ? t('refreshing') : t('refresh'))),
          h(VersionBadge, { t })),

        h('div', { style: styles.intro }, t('devicesIntro')),

        error ? h('div', { style: { ...styles.message, color: 'var(--dsw-alias-state-error-primary)' } }, `${t('devicesWarning')}${error}`) : null,
        !canUseToken && data ? h('div', { style: styles.hint }, t('localOnlyHint')) : null,

        remote.length > 0
          ? h('div', { style: deviceStyles.list }, ...remote.map(deviceRow))
          : h('div', { style: styles.hint }, data ? t('devicesEmpty') : t('refreshing')),

        note ? h('div', {
          style: {
            ...styles.message,
            color: note.kind === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)',
          },
        }, note.text) : null,

        h('div', { style: deviceStyles.divider }),

        h(SettingsPage, { t, signal }))
    }

    function DevicesIcon(props) {
      const size = (props && props.size) || 16
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 3, y: 4.5, width: 18, height: 11.5, rx: 2 }),
      h('path', { d: 'M9 20h6M12 16v4' }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(LOCALE_NS)
        ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'bridge-tunnel-hub: dictionaries')

        // 版本检查与一键升级需要宿主的插件管理接口；没有它时只显示版本与检查结果。
        ctx.inject(['remote', 'remote.pluginManager'], (scope) => {
          const remote = scope.get('remote')
          const manager = remote !== null && remote !== undefined ? remote.pluginManager : undefined
          pluginManagerApi = manager !== null && manager !== undefined ? manager : null
          scope.effect(() => () => { pluginManagerApi = null }, 'bridge-tunnel-hub: plugin manager reference')
        })

        ctx.effect(
          () => ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: LOCALE_NS,
            inject: () => ({ t }),
          }, (props) => h(DevicesPanel, { ...props, t }))),
          'bridge-tunnel-hub: devices panel',
        )

        ctx.effect(
          () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 40,
            label: () => t('navDevices'),
            locale: LOCALE_NS,
          }, (owner = {}) => h(DevicesIcon, { size: owner.size ?? 16 }))),
          'bridge-tunnel-hub: devices sidebar entry',
        )
      },
    }
  },
})
