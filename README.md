<div align="center">

<img src="./public/logo.png" width="96" height="96" alt="CFSM uTools Plugin Logo" />

# CFSM uTools Plugin

**在 uTools 中输入 `VPS` / `SM` + 关键字，毫秒级检索并操控你的 CF-Server-Monitor 节点卡片**

<p>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-087566?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/uTools-v7%20%26%20v8-11a489?style=flat-square" alt="uTools v7 & v8" />
  <img src="https://img.shields.io/badge/Runtime-Node%2016%2B%20%7C%20Chrome%20108%2B-2563eb?style=flat-square" alt="Node 16+ / Chrome 108+" />
  <img src="https://img.shields.io/badge/Preload%20Deps-Zero-059669?style=flat-square" alt="Zero Preload Deps" />
  <img src="https://img.shields.io/badge/Vitest-62%20Passed-16a34a?style=flat-square" alt="Vitest 62 Passed" />
  <img src="https://img.shields.io/badge/Works%20with-CF--Server--Monitor-f38020?style=flat-square" alt="CF-Server-Monitor" />
</p>

<p>
  <a href="#视觉预览">视觉预览</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#快捷键">快捷键</a> ·
  <a href="#代理与排障">代理与排障</a> ·
  <a href="#开发与上架">开发与上架</a>
</p>

</div>

---

## 视觉预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/dashboard-dark.png" alt="深色主题主卡片视图" />
      <br />
      <sub><b>深色主题 · 多状态节点卡片视图</b>（CPU / 内存 / 磁盘 / 三网延迟 / 流量 / 到期 / DDNS 漂移）</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/dashboard-light.png" alt="浅色主题主卡片视图" />
      <br />
      <sub><b>浅色主题 · 三态自动跟随系统</b>（内置 <code>darkreader-lock</code> 防反相）</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/search-pinyin.png" alt="拼音首字母高亮检索" />
      <br />
      <sub><b>拼音首字母跨字段检索</b>（输入 <code>xg</code> 同时高亮标题「香港」与备注「需关」）</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/server-detail.png" alt="节点详情抽屉" />
      <br />
      <sub><b>右侧详情抽屉</b>（三网丢包、DDNS 漂移对比、CMDB 资产与一键 SSH/面板）</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="./docs/screenshots/onboarding-proxy.png" width="660" alt="首次接入引导与系统代理检测" />
  <br />
  <sub><b>首次接入引导</b>（自动识别系统代理、一键跳转面板申请只读 Token，测试连接通过后解锁保存）</sub>
</p>

---

## 核心特性

- **`< 1 ms` 本地模糊检索 + 主框直出**：支持中文、全拼、拼音首字母、IPv4/IPv6、DDNS、地区别名、分组、厂商、标签与备注多字段检索，以及 `@online` / `@offline` / `@expiring` / `@high` / `@drifted`、`g:` / `r:` / `t:` / `p:` 内联筛选；uTools 主框输入 `sm 日本` / `vps hk` 通过 `onMainPush` 零等待推送最多 6 条实时摘要，选中直达详情抽屉。
- **零第三方依赖原生网络栈**：`preload.js` 仅引用 Node 16 内置模块（含 `net` / `tls`），默认自动识别 macOS（`scutil`）、Windows 注册表及 `HTTP(S)_PROXY` / `ALL_PROXY` / `NO_PROXY` 环境变量并遵守旁路规则；支持 `HTTP/HTTPS CONNECT` 与 `SOCKS5/SOCKS5H`（域名统一 `ATYP=0x03` 远程 DNS 解析）自定义代理与直连，内置 8s 全链路墙钟硬超时与「取消测试」。
- **极低 Cloudflare 额度消耗（`< 0.2%` 免费额度）**：采用 SWR 本地快照（默认 30s 刷新冷却、DDNS 独立 600s 间隔）+ 弱 `ETag` / `304 Not Modified` 零流量复核；窗口隐藏立即停止刷新，无任何后台 `setInterval` 轮询，坚决不挂常驻 WebSocket/SSE 防击穿 Durable Objects 额度。
- **最小权限与本机隐私隔离**：仅需 CFSM `scope: read` 只读 API Token（可一键跳转面板预填申请）；配置与快照仅原子写入本机插件数据目录（POSIX `0600`），绝不写入 `utools.db` 云同步库、不上传任何第三方服务器、零剪贴板监听与零统计埋点。
- **跨版本兼容**：完整兼容 uTools 7.x（Electron 22 / Chromium 108 / Node 16.17.1）与 uTools 8.x；`dist/package.json` 声明独立 CommonJS 作用域，`index.html` 采用无 `crossorigin` 经典 IIFE 脚本离线直启。

### 端到端数据流架构

```mermaid
flowchart LR
  U["uTools 主框 / 子输入框"] -->|"onMainPush · <1ms 本地索引"| P["preload.js (零依赖 Node 16)"]
  P -->|"原子读写 0600 (不入云库)"| L["本机数据目录 (config.json / snapshot.json)"]
  P -->|"系统代理 / HTTP CONNECT / SOCKS5 / 直连"| A["CFSM /api/v1/servers (read Token · ETag 304)"]
  P -.->|"独立间隔同步 (默认 600s)"| D["CFSM /api/v1/ddns"]
  P -->|"window.cfsmBridge (Object.freeze)"| R["React 19 卡片视图 (深浅三态 · 详情抽屉)"]
```

---

## 快速开始

### 1. 安装插件

- **方式一（推荐）**：在 uTools 插件应用市场搜索 **「CFSM 节点速查」** 直接安装。
- **方式二（本地构建导入）**：

  ```bash
  git clone https://github.com/tanpengsccd/cfsm-utools-plugin.git
  cd cfsm-utools-plugin
  npm ci && npm run build
  ```

  在 **uTools 开发者工具** 中选择本仓库构建生成的 `dist/plugin.json` 导入即可离线运行（无需启动本地服务）。

### 2. 三步完成首次接入

1. 呼出 uTools，输入 `CFSM`（或 `VPS` / `SM`）进入首次接入指引页。
2. 填写你的自建面板地址（如 `https://panel.example.com`），点击 **「一键申请只读 Token ↗」** 跳转 CFSM 后台自动预填 `scope=read` 签发 Token，复制并粘贴回输入框。
3. 点击 **「测试连接」** 确认走线与节点数正常后，点击 **「保存并进入主页面」** 即可开始毫秒级检索。

### 3. 支持的 uTools 指令

| 触发指令 | 功能 | 示例 |
| --- | --- | --- |
| `VPS` / `SM` / `CFSM` / `服务器监控` | 打开完整节点卡片面板并自动聚焦子输入框 | `VPS` |
| `vps <关键字>` / `sm <关键字>` / `cfsm <关键字>` | uTools 主框实时推送最多 6 条匹配摘要（`onMainPush`） | `sm xg cn2`、`vps @offline`、`cfsm 192.0.2.11` |
| `VPS设置` / `SM设置` / `CFSM设置` | 直达插件设置弹窗（地址、Token、代理、偏好） | `CFSM设置` |

---

## 快捷键

> Windows / Linux 请使用 `Ctrl` 替代 `⌘`；在输入框编辑文本时保留系统原生按键行为。

| 按键 | 功能说明 |
| --- | --- |
| `↑` `↓` `←` `→` | 在节点卡片网格中移动选中项（搜索框中按 `↓` 切入卡片网格） |
| `Enter` | 执行默认回车动作（初始为复制主 IP，可在设置页自定义） |
| `Space` / `⌘I` | 展开或关闭当前节点的右侧详情抽屉（双击卡片非按钮区同样生效） |
| `⌘C` / `⌘⇧C` | 无文本选区时复制主 IP（有选区保留原生复制）/ 强制复制主 IP |
| `⌘S` | 复制 SSH 连接命令（优先使用 CMDB 中的 SSH 别名） |
| `⌘T` | macOS 拉起 Terminal 直接发起 SSH；其他平台或拉起失败时自动复制命令 |
| `⌘O` | 在外部浏览器打开该节点在 CFSM 面板中的详情页 |
| `⌘R` | 强制向面板刷新节点与 DDNS 快照（忽略冷却时间与 ETag） |
| `⌘,` | 打开插件设置弹窗 |
| `Esc` | 依次关闭设置弹窗、详情抽屉或预览引导页 |

---

## 代理与排障

### 配置项一览

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| **CFSM 面板地址** | — | 完整 `http://` 或 `https://` 地址，不含内嵌凭据、查询参数与锚点 |
| **只读 API Token** | — | 仅需 CFSM `scope: read` 权限的 `cfsm_*` Token |
| **网络代理** | 跟随系统代理 | 支持 `跟随系统代理`（自动读 macOS `scutil` / Win 注册表 / 环境变量，未检出则直连）、`自定义代理`（`http`/`https`/`socks5`/`socks5h`）与 `直连` |
| **请求超时** | `8` 秒 | 支持 `3–30` 秒整数；覆盖代理握手、TLS 与响应读取全链路，期间可点击「取消测试」中断 |
| **User-Agent** | `CFSM-uTools-Plugin/0.1.0` | 如面板启用了 Cloudflare WAF 或按 UA 放行 `/api/v1/*`，可改为站点允许的自定义 UA |
| **刷新冷却 / DDNS 间隔** | `30s` / `600s` | 进入插件或主框检索超冷却时间才静默同步，命中 `304` 仅更新时间戳 |
| **交互偏好** | 复制 IP / 跟随系统 | 可自定义默认回车动作、三态主题、操作后自动隐藏窗口及是否显示隐藏节点 |

### 常见问题速查

- **测试连接超时或失败**：报错信息会自动标明当前「走线」（如 `直连`、`系统代理` 或 `自定义代理`），请据此核对代理端口与连通性，展开「网络代理与高级设置」调整后重测。
- **遇到 HTTP 403 / WAF 拦截页面**：确认 Token 未失效且具备 `read` 权限；若面板前置 WAF 拦截默认 UA，请在「网络代理与高级设置」填写站点针对 `/api/v1/*` 放行的自定义 `User-Agent`。
- **提示「Preload 桥接未加载」**：请确保导入的是完整构建目录 `dist/`（必须保留同级的 `dist/preload.js` 与声明 `"type": "commonjs"` 的 `dist/package.json`），勿只移动单个文件。
- **凭据安全与缓存清理**：`config.json` 与 `snapshot.json` 仅存于本机插件数据目录（POSIX `0600`），可在「设置 → 高级设置」一键清除本地快照缓存。

---

## 开发与上架

### 本地验证与合规门禁

```bash
npm ci
npm run typecheck   # TypeScript 严格类型检查
npm test            # 运行全部 62 项 Vitest 单元与组件测试
npm run build       # 构建至 dist/（target: chrome108, IIFE）
npm run selfcheck   # 执行 uTools 发行产物 11 项合规静态自检
```

### 两种清单的区别

| 清单文件 | 适用场景 | 说明 |
| --- | --- | --- |
| `dist/plugin.json` | **日常使用、离线验收与打包上架（推荐）** | 无 `development.main`，直接加载本地 `dist/index.html`、`dist/preload.js` 与 `dist/package.json`，无需启动开发服务器。打包 `.upx` 与提交 uTools 商店审核请务必选择此文件。 |
| `plugin.dev.json` | **开发期 HMR 热重载调试** | 需先运行 `npm run dev`（监听 `http://127.0.0.1:5173`）；直接用浏览器访问 `http://127.0.0.1:5173` 可预览内置脱敏演示数据（切勿在演示环境填入真实凭据）。若开发者工具限定文件名，可临时复制为根目录 `plugin.json`，调试后删除并切回 `dist/plugin.json`。 |

> uTools 插件应用市场上架文案、打包 `.upx` 步骤与官方审核自查清单详见 [docs/utools-store-listing.md](./docs/utools-store-listing.md)。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
