> [!NOTE]
> 兼容 DSH 0.2.x、0.3.x 与 0.4.x（`engines.dsh` 见 `package.json`）；实测 `0.2.0-rc.2`、`0.2.1-rc.5`、`0.2.2-rc.5`、`0.3.0-rc.5`、`0.4.0-rc.1`（Linux CI 逐版本装载验证）。

# dsh-bridge-tunnel-hub

[![DSH compatibility](https://github.com/NEVSTOP-LAB/dsh-bridge-tunnel-hub/actions/workflows/dsh-compat.yml/badge.svg)](https://github.com/NEVSTOP-LAB/dsh-bridge-tunnel-hub/actions/workflows/dsh-compat.yml)

把每台机器上 [dsh-bridge](https://github.com/wenbin-wb/dsh-bridge) 的公网隧道地址汇总到一个 secret Gist：地址变了自动更新，每 4 小时整点刷新一次在线状态，任何一台机器随时查得到。

## 解决什么问题

dsh-bridge 默认的 Cloudflare 免登录临时隧道每次重启都会换一个 `*.trycloudflare.com` 域名。人在外面、或者有第二台机器时，就不知道现在该连哪个地址了。

本插件在每个 DSH 进程里做三件事：

1. 从 dsh-bridge 的落盘状态里采到本机当前的公网地址；
2. 对这个地址做一次端到端探活，通了才上报；
3. 写进一个 Gist：一行一台机器，Markdown 链接可直接点开。

此外每 4 小时整点做一次同样的采集与探活，只刷新"最后在线时间"——超过间隔没刷新的机器就说明可能离线了。

同时把本机主机名来源登记进 dsh-bridge 的「自定义允许来源」，局域网里 DHCP 换 IP 后仍可用 `http://<主机名>:<端口>` 直接访问（见[主机名来源](#主机名来源)）。

## 安装

```powershell
dsh plugin --profile <profile> add github:NEVSTOP-LAB/dsh-bridge-tunnel-hub
```

装好后左侧栏会多一个「设备」入口：里面既能连别的机器，也能看本机状态、改配置、看日志。

## 首次运行

1. 插件启动后自动扫描 `~/.dsh-bridge/cloudflared.log`（或 dsh-bridge 的固定域名配置）拿到本机地址；
2. 如果本机还没有登记 Gist，先在**账号下搜索已有登记**：描述等于插件名，或文件里同时包含 `tunnels.md` 与 `dsh-bridge-tunnel-hub.json`（描述被改过也能认出来）；
   - 找到就加入它（不会另建一个），已有其它机器的条目原样保留；
   - 找到多个时优先描述匹配、其次取最早创建的；加入后写入会把描述改回插件名；
   - 找不到才创建新的 secret Gist；
3. Gist ID 记在本机状态文件里，后续只做读改写。

token 的取用顺序：插件设置里的 `token` → 环境变量 `GH_TOKEN` / `GITHUB_TOKEN` → `gh auth token`。本机装了 gh 并登录过就不需要额外配置。

> [!NOTE]
> 多台机器都会自动加入账号里最早创建的那个登记 Gist。账号里如果已经存在多个（比如旧版本各建了一个），插件会加入最早创建的那个并在日志里告警，其余需要手动删除——或者先把要保留的那个填进设置里的「Gist 链接」，再让其它机器保存即可。

> [!NOTE]
> Gist 属于创建它的那个 GitHub 账号。多台机器要写入同一个 Gist，就必须使用同一个账号的 token；只读的机器不需要 token。

## Gist 里有什么

| 文件 | 内容 |
|---|---|
| `tunnels.md` | 一行一台机器，Markdown 链接 + 最后在线时间：`- [thinkcentre-yao](https://xxx.trycloudflare.com) — 2026-11-12 08:45 +08:00` |
| `dsh-bridge-tunnel-hub.json` | 每台机器最后一次确认在线的时间、机器 ID 与隧道类型 |

`dsh-bridge-tunnel-hub.json` 里只保留判断在线所需的最小信息：

```json
{
  "name": "ThinkCentre-Yao",
  "machineId": "938b1ddf-...",
  "url": "https://xxx.trycloudflare.com",
  "kind": "quick",
  "updatedAt": "2026-11-12T00:00:00.000Z"
}
```

不写 Node 版本、bridge 版本、平台这类信息——汇总文件会长期留在云端，少一项就少一项泄露面。

## 整点刷新与在线判断

- 默认每 4 小时整点（00:00 / 04:00 / 08:00 / 12:00 / 16:00 / 20:00，本地时区）刷新一次：采集 → 探活 → 更新 `tunnels.md` 行尾时间与 `updatedAt`。
- 探活不过就不刷新：宁可让时间停在旧值，也不把离线机器显示成在线。
- 探活是「请求 `/__dsh_bridge__/auth-status` 并拿到 JSON」。单次超时不等于离线：失败后隔 1.5 秒再试一次，两次都失败才判不可达；超时长度取 `probeTimeoutMs`，上报与设备列表用同一个值。
- 设备列表的「在线」也是探活结果，由本机 DSH 发出，与浏览器能不能打开该地址是两件事。
- `tunnel_list` 会把 `updatedAt` 超过「间隔 + 1 小时」的机器标成 `stale: true`（可能离线）。
- 地址变化时不等整点，立刻上报。
- 内容没变就不写新版本：状态文件按机器条目的内容比较（不看键顺序），两台机器轮流写同一个 Gist 也不会互相触发重写。
- 间隔可改：`heartbeatHours`，设为 `0` 关闭整点刷新。
- 时间按写入那台机器的本地时区生成，带偏移量（如 `+08:00`），跨时区读也不会歧义。

> [!NOTE]
> 断网、DSH 没运行、机器关机都会让 `updatedAt` 停住——这正是判断在线的依据。多台机器如果恰好同一整点写 Gist，极小概率互相覆盖一次，下一次刷新会恢复。

## 设备页

左侧栏的「设备」是唯一入口，页面从上到下：

- 顶部只列**远程设备**，横向紧凑排开（每张卡固定宽度，多了自动换行）；每张卡有名称、在线/离线状态、最后在线时间与「连接」；探活没通过时卡片上写出失败原因（超时、`HTTP 530` 等）。
- 页头左侧是刷新：重新读汇总并探活，转圈表示正在刷新；进入页面时先显示上次的缓存，刷新结果再覆盖。
- 设备状态每分钟自动重探一次（页面在后台时不探），一次瞬时失败不会让卡片一直挂着「离线」。
- 刷新旁边是**版本与更新**：显示当前版本，点「检查更新」查 GitHub 上的 tags 与 releases；有新版时直接给出「更新到 release/tag …」，点一下由宿主插件管理接口 `installBundle` 升级，刷新页面生效。- 下面分两列：左边是「当前状态」与「配置」，右边是运行日志；窗口变窄时两列自动改成上下。
- 分隔线以下是本机的隧道内容（原先设置页里的那一节整体搬到这里）：
  - 当前状态：本机地址、最近一次上报、下次整点刷新、最近错误、Gist 链接；
  - **立即更新**：不等整点，马上采集 + 探活 + 写 Gist（换机器、隧道刚重启时用）；
  - 配置：机器名、Gist、token、扫描/探活/心跳参数、路径与兜底地址，保存后插件按新配置重新加载；「Gist 链接 / Gist ID」留空时会显示当前实际在用的登记，不再是空白。
  - 最近 24 小时运行日志：采集到哪个地址、探活结果、写入结果、错误原因。

日志写在 `%USERPROFILE%\.dsh\dsh-bridge-tunnel-hub\logs\dsh-bridge-tunnel-hub.log`：
单文件上限 256 KiB，超过就轮转成 `.1`、主文件清空（最多两份）；界面只读最近 24 小时的条目。
所以日志既不会无限增长，也不会把很久以前的内容翻出来。

> [!NOTE]
> 设置页不再有「隧道地址汇总」这一节：状态、配置与日志都在「设备」页里。

点「连接」会在新窗口打开那台设备的 DSH。第一次连接要过对方的访问认证，两种方式：

1. **访问密码**：跟着登录页输入一次。浏览器会记住 30 天，但临时隧道每次重启换域名，cookie 对不上，就得重新输入；
2. **免密 token（推荐）**：在那台设备的 dsh-bridge 设置页复制「免密链接」（形如 `https://xxx.trycloudflare.com/?auth=dsh_…`），粘到本面板对应设备的「免密…」里保存一次。之后点「连接」直接进入，隧道换域名也不用再输。

保存时会按对方真实响应校验：token 不对或已重置会当场报错，不会存下一个用不了的凭据；对方没开访问认证时提示"不需要免密 token"，也不保存。

> [!NOTE]
> 免密 token 只存在本机 `%USERPROFILE%\.dsh\dsh-bridge-tunnel-hub\devices.json`（权限 0600），不进 Gist，也不回传到页面脚本：连接时由宿主 302 到带 `auth` 的设备地址，浏览器拿到的仍是对方自己的 cookie。

> [!NOTE]
> 免密设置只对**本机直连**开放。经隧道或远程访问打开的面板看不到「免密…」按钮，点「连接」只会打开对方的登录页——否则任何已登录本机 DSH 的远程访客都能取走邻居的凭据。

## 工具

| 工具 | 用途 |
|---|---|
| `tunnel_self` | 本机当前的隧道地址、采集来源、最近一次上报结果、下一次整点刷新时间、Gist 位置 |
| `tunnel_list` | 汇总里所有机器的地址、最后在线时间、当前是否可达、是否可能离线 |
| `tunnel_publish` | 立即把本机地址重新写一遍（手动纠错或验证链路） |

## 配置

| 配置项 | 默认 | 说明 |
|---|---|---|
| `machineName` | 空（用主机名） | 本机在 Gist 里显示的名字；表单会回填当前生效的名字，可直接改 |
| `gistUrl` / `gistId` | 空 | 手填已有 Gist；留空则首次启动自动创建 |
| `token` | 空 | 写入用的 GitHub token；留空回退到环境变量与 gh |
| `logPath` | 自动探测 | dsh-bridge 的 `cloudflared.log` 路径 |
| `bridgeConfigPath` | 自动探测 | dsh-bridge 的 `config.json` 路径 |
| `scanIntervalSec` | 120 | 地址变化检测间隔（最小 5 秒） |
| `probeTimeoutMs` | 8000 | 探活超时 |
| `autoPublish` | true | 关掉后只采集不上报，`tunnel_publish` 仍可手动写 |
| `manualUrl` | 空 | 读不到日志时手填本机地址 |
| `heartbeatHours` | 4 | 整点刷新间隔（小时），`0` 关闭 |
| `autoRegisterHostname` | true | 自动把本机主机名来源登记进 dsh-bridge 的「自定义允许来源」 |

改机器名后，旧名字那一行会在下一次上报时被删除，不会留下孤儿条目。

## 主机名来源

局域网里 DHCP 会让 IP 一直变，而 dsh-bridge 只把**网卡 IP** 列进允许来源：用 `http://<主机名>:3082` 打开时页面能加载、资源与插件都在，但 WebSocket 升级被拒（`403 Forbidden`），界面一直显示「重新连接中」。主机名不随 DHCP 变化，所以登记一次就能长期用。

`autoRegisterHostname` 默认开启：每轮扫描（启动、定时、整点心跳）把 `http://<本机主机名小写>:<桥接端口>` 并入 dsh-bridge 的「自定义允许来源」，已存在则不重复写。

- **端口不用填**：dsh-bridge 把隧道指向自己，cloudflared 启动行里有 `url:http://127.0.0.1:<端口>`，插件从日志尾部嗅探；再叠加上次成功用的端口与缺省 3082，逐个用 `/__dsh_bridge__/auth-status` 验证（该路径返回 JSON 才算桥接，不会把 DSH 原生端口当成桥接）。换了端口也不用改配置。
- 写入走 dsh-bridge 自己的 HTTP RPC（`POST /dsh-bridge/saveCustomOrigins`，先经 `/__dsh_bridge__/loopback-token` 领本机管理令牌），**保存即生效**，不需要重启 DSH；直接改 `config.json` 则要等插件重新加载。
- 浏览器发 `Origin` 时主机名一律小写，dsh-bridge 又按精确字符串比较，所以登记值也写小写——手填大写的同一条不会命中。
- 只补本机主机名这一条，不动列表里的其他来源；关掉开关即停止登记，已登记的那条保留（可在 dsh-bridge 面板里删）。
- 桥接没开、或从未设置过任何密码（dsh-bridge 对敏感配置要求先设密码）时登记失败，失败原因显示在设备页「主机名来源」一行，下一轮扫描自动重试。

## 采集规则

1. `manualUrl` 有值就用它；
2. dsh-bridge 配了固定域名（`config.json` 的 `cloudflared.hostname`）时用固定域名；
3. 否则取 `cloudflared.log` 里**最后一次**出现的 `*.trycloudflare.com` 地址。

对外地址一律收敛成 `scheme://host`：查询串、片段、路径全部丢弃，所以带 `?auth=` 的扫码免密地址不会被写进 Gist。

升级时旧文件会自动迁移，不需要手工处理：`tunnels.txt` 并入 `tunnels.md` 后删除；`status.json` 改名为 `dsh-bridge-tunnel-hub.json` 后删除旧名。旧条目没有时间，等那台机器下一次刷新时会补上。

## 安全边界

> [!WARNING]
> GitHub 的 secret Gist 不是私有仓库：它不搜索、不列出，但持有链接的人可以读取。
>
> 本插件的设计把这条边界算进去了：
> - 只写裸地址，绝不写 `?auth=` 免密凭据；
> - 状态里只保留机器名、机器 ID、地址、隧道类型与最后在线时间；
> - 地址本身仍受 dsh-bridge 的访问认证保护；
> - 免密 token 只存在本机（0600 文件），不进 Gist；连接时由宿主 302 转发，不经过页面脚本；
> - 别把 Gist 链接贴到公开渠道。

## 排障

| 现象 | 检查 |
|---|---|
| `tunnel_self` 显示 `没有找到隧道地址` | dsh-bridge 的 Cloudflare 隧道是否开着；`logPath` 是否指对 |
| `隧道地址暂不可用` | 隧道刚重启尚未就绪，或本机出网不通；插件会自动重试 |
| `没有可用的 GitHub token` | 配置 `token`，或 `gh auth login` |
| `GitHub 401/403` | token 缺 `gist` 权限 |
| `GitHub 404` | Gist 被删：插件会自动重建；也可能是 token 看不到它 |
| `tunnel_list` 里 `stale: true` | 该机器超过「心跳间隔 + 1 小时」没有刷新，可能离线或 DSH 没运行 |
| 卡片显示离线，但浏览器能打开该地址 | 卡片反映的是**本机 DSH 探活**的结果，不是浏览器能否访问；看卡片上的探活失败原因，页面每分钟自动重探，也可点刷新或把 `probeTimeoutMs` 调大 |
| 左侧栏没有「设备」入口 | 插件是旧版本，或装好后没重启 DSH；`main` / `sidebar.panellist` 槽位由宿主提供 |
| 「免密…」按钮不出现 | 当前页面不是本机直连（经隧道或局域网访问），或该行是本机 |
| 保存免密时提示 token 不正确 | 对方重置过免密 Token，或有访问密码但没开扫码免密；重新复制「免密链接」再保存 |
| 页面能打开、资源与插件正常，但一直显示「重新连接中」 | 用主机名访问时该来源不在 dsh-bridge 的允许列表，WebSocket 升级被拒（`403`）。开着 `autoRegisterHostname` 等一轮扫描，或直接用 dsh-bridge 面板给出的 IP 地址；设备页「主机名来源」一行会写出失败原因 |

## 开发

```powershell
node --test test/*.test.mjs
```

测试用内存版 Gist（`test/fake-github.mjs`），不访问网络，也不需要先安装依赖。
