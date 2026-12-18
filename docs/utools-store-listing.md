# uTools 插件应用市场上架资料（CFSM 节点速查）

本文档用于向 **uTools 插件应用市场** 提交审核与上架，所有功能描述、触发指令、权限边界与快捷键均与当前源码及 `public/plugin.json` 保持 100% 一致。

---

## 1. 插件基本信息填写建议

| 字段 | 建议填写值 | 说明 |
| --- | --- | --- |
| **插件名称** | `CFSM 节点速查`（备选：`CF-Server-Monitor 助手`） | 明确定位为自建 CF-Server-Monitor 配套效率助手，不冒充 Cloudflare 或任何云厂商官方产品 |
| **一句话简介**（≤ 40 字） | `CFSM 自建监控助手：秒搜 VPS 状态、延迟、DDNS 与一键 SSH` | 共 37 字符（含空格与符号），精准概括前置依赖与核心能力 |
| **推荐分类** | `开发工具`（或 `运维效率` / `系统工具`） | 面向自建服务器监控与运维场景 |
| **关键词标签** | `VPS`、`服务器监控`、`CFSM`、`SSH`、`DDNS` | 不堆砌无关高频词 |
| **版本号** | `0.1.0` | 与 `package.json` 一致 |
| **适用平台** | `macOS`、`Windows`、`Linux` | 兼容 uTools 7.x（Electron 22 / Node 16）与 uTools 8.x |
| **宣传图建议** | 使用 `docs/screenshots/` 下 5 张 2x 高清脱敏图 | 建议顺序：`dashboard-dark.png` → `dashboard-light.png` → `search-pinyin.png` → `server-detail.png` → `onboarding-proxy.png` |

---

## 2. 插件应用市场详细说明（可直接复制粘贴）

> 以下分隔线之间的 Markdown 正文可直接粘贴至 uTools 开发者后台的「插件详情介绍」栏位。

---

### 简介

**CFSM 节点速查** 是一款面向自建 **CF-Server-Monitor（CFSM）** 面板的开源配套效率插件（独立第三方开源项目，非 Cloudflare 官方应用）。通过只读 API Token 接入你自己的监控面板，在 uTools 主框或卡片视图中毫秒级检索全部 VPS 节点状态、三网延迟、月流量、到期时间、DDNS 漂移与 CMDB 资产，并支持一键复制 IP / SSH 命令、拉起终端或打开面板详情。

### 使用前置条件

1. 你已自行部署并可访问 **CF-Server-Monitor** 服务端面板（支持 `http://` 或 `https://`）。
2. 在自建面板后台签发一个 **`scope: read` 只读权限的 API Token**（首次进入插件填入面板地址后，可点击「一键申请只读 Token ↗」跳转至你的面板自动预填申请表单）。

> 本插件仅连接用户本人填写的自建面板地址，不提供公共服务器监控服务，也不依赖任何第三方中转后端。

### 核心功能

- **uTools 主框实时推送（`onMainPush`）**：在主框直接输入 `vps`、`sm` 或 `cfsm` 加空格与关键字（如 `sm xg`、`vps @offline`、`cfsm 192.0.2.11`），立即基于本机缓存推送最多 6 条节点实时摘要，回车直达对应节点详情。
- **多字段模糊与拼音检索**：支持节点名、中文全拼、拼音首字母（如 `xg` 匹配「香港」）、IPv4/IPv6、DDNS 域名、地区别名、分组、厂商、标签与备注模糊搜索；支持 `@online` / `@offline` / `@expiring` / `@high` / `@drifted` 与 `g:` / `r:` / `t:` / `p:` 内联筛选语法。
- **多维度节点卡片与详情抽屉**：一屏浏览 CPU、Load、内存、磁盘、实时上下行速率、三网延迟与丢包、月流量配额、到期提醒与 DDNS 漂移告警；展开右侧抽屉可查看完整系统信息、IPv4/IPv6 一键复制、DDNS 同步前后 IP 对比及 CMDB 费用/SSH 资产。
- **零依赖网络与代理适配**：内置纯 Node 16 原生网络栈，默认自动识别 macOS / Windows 系统代理与环境变量（支持旁路规则，未检测到时直连），亦可切换 `HTTP` / `HTTPS` / `SOCKS5` / `SOCKS5H` 自定义代理或直连；支持自定义 `User-Agent`（适配站点 WAF 放行规则）与 `3–30` 秒全链路超时控制及一键「取消测试」。
- **低开销按需同步**：采用本地快照 + 默认 30 秒刷新冷却 + 弱 `ETag / 304` 条件复核，DDNS 按独立间隔（默认 600 秒）同步；窗口隐藏即停止刷新，不创建常驻后台轮询或长连接，避免消耗过多的服务端/Cloudflare 额度。
- **深浅三态主题**：支持跟随 uTools 系统主题或手动固定为浅色 / 深色模式。

### 支持指令清单

| 触发词 / 规则 | 用途 |
| --- | --- |
| `VPS`、`SM`、`CFSM`、`服务器监控` | 打开完整节点卡片面板并聚焦子输入框 |
| `vps <关键字>`、`sm <关键字>`、`cfsm <关键字>` | 在 uTools 主框实时检索并推送最多 6 条匹配摘要（长度 4–120 字符） |
| `VPS设置`、`SM设置`、`CFSM设置` | 直接打开插件设置窗口（面板地址、只读 Token、网络代理、交互偏好） |

### 快捷键一览

> Windows / Linux 请使用 `Ctrl` 替代 `⌘`；输入框聚焦编辑时保留原生编辑按键。

| 快捷键 | 操作 |
| --- | --- |
| `↑` `↓` `←` `→` | 在节点卡片之间移动选中项 |
| `Enter` | 执行默认回车动作（默认复制主 IP，可在设置页改为复制 SSH / 终端直连 / 打开面板 / 查看详情 / 复制 DDNS） |
| `Space` / `⌘I` | 展开或关闭当前节点详情抽屉（双击卡片非按钮区域同样生效） |
| `⌘C` / `⌘⇧C` | 无文本选区时复制主 IP / 强制复制主 IP |
| `⌘S` | 复制 SSH 命令 |
| `⌘T` | macOS 拉起 Terminal 直接发起 SSH；Windows / Linux 或拉起失败时自动复制 SSH 命令到剪贴板 |
| `⌘O` | 在默认浏览器打开该节点对应的 CFSM 面板页面 |
| `⌘R` | 强制从面板同步最新节点与 DDNS 快照 |
| `⌘,` | 打开插件设置 |
| `Esc` | 依次关闭设置窗口、详情抽屉 |

### 安全与隐私承诺

- **明文零依赖 Preload**：`preload.js` 为明文可读 CommonJS 脚本，不混淆、不压缩、无任何第三方依赖（仅调用 Node 16 内置模块），便于官方审核与用户审计。
- **凭据仅存本机，不入云同步**：面板地址、只读 API Token 与节点快照仅保存在本机插件数据目录（`config.json` / `snapshot.json`，POSIX 系统默认 `0600` 权限），绝不写入 `utools.db` / `utools.dbStorage` 云同步库，卸载或手动清除缓存即可删除。
- **最小权限与零追踪**：仅需只读 Token；网络请求仅发往用户显式配置的自建面板及可选代理；无任何统计埋点、广告、远程脚本加载、剪贴板监听或后台常驻轮询。

---

## 3. v0.1.0 首次发布更新日志

```markdown
### v0.1.0（首次发布）

- 支持通过只读 API Token 接入自建 CF-Server-Monitor 面板，提供首次接入引导与「一键申请只读 Token ↗」跳转
- 支持 uTools 主框 `vps / sm / cfsm + 关键字` 实时推送（`onMainPush`）及卡片内中文、全拼、拼音首字母、IP、DDNS、标签与内联语法检索
- 完整展示节点 CPU/内存/磁盘、实时网速、三网延迟丢包、月流量进度、到期倒计时、DDNS 漂移与 CMDB 资产详情抽屉
- 内置零依赖原生网络与代理引擎：支持自动探测系统代理、HTTP/HTTPS CONNECT 与 SOCKS5/SOCKS5H（远程 DNS）自定义代理、直连、自定义 User-Agent 与 3–30s 全局硬超时取消
- 采用本地 0600 快照缓存 + 30s 冷却 + ETag/304 按需复核，窗口隐藏零轮询，不写入 uTools 云同步库
- 适配 uTools 7.x（Electron 22 / Chromium 108 / Node 16）与 uTools 8.x，支持深浅三态主题与全键盘快捷操作
```

---

## 4. 打包 `.upx` 与提交审核操作步骤

### 步骤一：构建并执行本地静态合规门禁

在仓库根目录执行：

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run selfcheck
```

确认全部 5 项命令退出码为 `0`（62/62 测试通过、11/11 `selfcheck` 门禁通过）。

### 步骤二：使用 uTools 开发者工具导入并打包 `.upx`

1. 打开 **uTools 开发者工具**，新建或选择本项目。
2. 点击 **选择 `plugin.json`**，务必指向构建输出目录中的 **`dist/plugin.json`**（切勿选择仓库根目录的 `plugin.dev.json`）。
3. 核对加载目录为完整的 `dist/`（包含 `index.html`、`plugin.json`、`preload.js`、`package.json`、`logo.png` 与 `assets/`，不含 `docs/` 或任何截图/源码）。
4. 在开发者工具中本地点击运行，真机复验首次引导、系统代理检测、连接测试、主框 `onMainPush`、深浅主题与详情抽屉均正常。
5. 点击 **打包** 生成 `.upx` 安装包，上传至 uTools 开发者后台并粘贴上方插件详情与 `v0.1.0` 更新日志，附上 `docs/screenshots/` 中的脱敏预览图提交审核。

### 步骤三：提交审核前官方自查确认清单

对照 `uTools-Labs/utools-plugin-selfcheck-skill` 核验以下全部红线项：

- [x] **清单合规**：`dist/plugin.json` 仅含官方允许字段，无 `development.main`，3 个 feature 均同时具备 `explain`（v7）与 `description`（v8），单个 `mainPush: true` feature 仅含非通配正则指令，无超限普通关键词。
- [x] **原创图标**：`dist/logo.png` 为 `256×256` 原创 PNG，SHA-256 非 uTools 默认占位图标哈希。
- [x] **Preload 透明安全**：`dist/preload.js` 为明文未混淆 CommonJS（配 `dist/package.json` 声明 `"type": "commonjs"`），零第三方依赖，仅使用无 `node:` 前缀的 10 个 Node 16 内置模块；最小暴露 `window.cfsmBridge`（`Object.freeze`）；零 `eval` / `new Function` / `shell: true` / `setInterval` / `utools.db` 调用。
- [x] **产物目录卫生**：`dist/` 仅包含运行必需的 7 个文件，零 `.map`、`.md`、测试文件、隐藏文件、截图或原生二进制残留；`dist/index.html` 无外部 `<script>`、无 `type="module"` 与 `crossorigin`。
- [x] **文案与实现一致**：商店简介、指令清单、快捷键、跨平台 SSH 降级行为与隐私承诺均与实际代码 100% 吻合，无夸大与虚假宣传。
- [x] **数据脱敏**：仓库文档、商店截图与示例数据 100% 使用 RFC 2606 / RFC 5737 / RFC 3849 占位符，零个人域名、真实公网 IP、Token 或主机信息泄露。
