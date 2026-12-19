<div align="center">

<img src="public/logo.png" width="76" height="76" alt="CFSMX / CFSM × uTools 插件 Logo" />

# CFSMX / CFSM × uTools 插件

<p>
  <img src="https://img.shields.io/badge/Version-v0.2.0-087566?style=flat-square" alt="v0.2.0" />
  <img src="https://img.shields.io/badge/uTools-v7%20%26%20v8-11a489?style=flat-square" alt="uTools v7 & v8" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563eb?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Preload-Zero--Dep-059669?style=flat-square" alt="Zero-Dep Preload" />
</p>

**呼出 uTools 毫秒级秒搜、编辑与操控你的服务器节点——适配基于 CFSM 扩展的 [CFSMX](https://github.com/tanpengsccd/CF-Server-Monitor)（全功能读写 + 随路权限探测），并向后兼容原版 CFSM 只读/基础功能。**

<br />

<img src="docs/screenshots/hero-split-dashboard.png" alt="CFSM × uTools 插件主看板左暗右亮斜线实景" />

<sub>左暗黑 · 右浅色斜线实景，同一窗口原生双主题（100% 脱敏演示数据）</sub>

</div>

---

## 30 秒套件上手

1. **打开面板**：部署并打开你的 **[CFSMX](https://github.com/tanpengsccd/CF-Server-Monitor)**（基于 CFSM 扩展版）或原版 **CFSM** 自建监控面板。
2. **一键接入**：在 uTools 加载插件，填写面板地址 → 点击 **「申请只读 / 读写 Token ↗」** 自动跳面板预填签发 → 点击 **「测试连接」** 通过后保存（默认自动识别系统代理）。
3. **随时秒搜**：呼出 uTools 敲 `sm 日本` / `vps` 秒搜卡片，一键 SSH、看三网延迟、4 分区编辑节点与同步 DDNS。

---

## 核心亮点

| 维度 | 能力一览 |
| --- | --- |
| **极速秒搜 & CF 额度友好** | `< 1 ms` 本地中文/全拼/首字母/IP/DDNS 检索 + 主框 `onMainPush` 直出；本地快照 + 30s SWR 冷却 + 弱 ETag 304 + 随路权限头 0 额外请求，零常驻 WebSocket/轮询 |
| **只读兼容 × 读写双模** | `read` 令牌安全速查，写按钮带 `12px` 锁标柔和锁定并置顶知会一键升级；`full` 令牌解锁新增即装、4 分区节点编辑、CMDB 资产、快捷/全量 DDNS、本地排序一次提交 |
| **防误删安全机制** | 删除节点采用非原生弹窗 + 探针卸载命令获取 + 节点名完全匹配短语解锁 + **10 秒可撤回倒计时条**（倒计时内撤回 0 服务端请求） |
| **零依赖原生安全** | 明文 CommonJS `preload.js` 仅用 Node 16 内置模块；自动识别 macOS/Windows 系统代理与 HTTP/SOCKS5；凭据仅落本机 `0600` 文件不入云库，改密/Token 等高危操作统一跳 Web 管理端 |

<p align="center">
  <img src="docs/screenshots/feature-dualmode-split.png" alt="左暗黑只读锁定与一键升级 · 右浅色读写四分区编辑抽屉" />
  <br />
  <sub>左暗黑：只读模式 <code>12px</code> 锁标 + 置顶知会 Toast 一键申请读写 Token　｜　右浅色：读写模式 4 分区节点编辑抽屉</sub>
</p>

<p align="center">
  <img src="docs/screenshots/feature-safety-split.png" alt="左暗黑防误删安全机制与十秒撤回 · 右浅色首次引导与系统代理自动检测" />
  <br />
  <sub>左暗黑：卸载命令 + 节点名短语解锁 + 10 秒安全撤回倒计时　｜　右浅色：首次接入引导 + 系统代理自动检测与测通门禁</sub>
</p>

---

## 指令与快捷键速查

> Windows / Linux 用 `Ctrl` 替代 `⌘`；在输入框编辑文本时保留系统原生按键行为。

| 类别 | 指令 / 按键 | 作用 |
| --- | --- | --- |
| **uTools 指令** | `VPS` / `SM` / `CFSM` / `服务器监控` | 打开节点卡片面板并自动聚焦搜索框 |
| **主框秒搜** | `vps <词>` / `sm <词>` / `cfsm <词>` | uTools 主框实时推送最多 6 条摘要（支持拼音、`@offline`、`g:` 等筛选） |
| **设置直达** | `VPS设置` / `SM设置` / `CFSM设置` | 直达插件设置弹窗（地址、Token、代理与偏好） |
| **浏览与聚焦** | `↑ ↓ ← →` · `Enter` · `Space` / `⌘I` · `/` / `⌘K` | 切换卡片 · 默认动作（复制 IP） · 开关详情抽屉 · 聚焦搜索 |
| **节点管理** | `e` / `d` / `c` / `s` · `Alt + ↑ / ↓` | 快捷打开编辑 / DDNS / 安装命令 / 复制 SSH · 排序模式调序 |
| **常用操作** | `⌘C` / `⌘⇧C` · `⌘S` · `⌘T` · `⌘O` · `r` / `⌘R` · `⌘,` · `Esc` | 复制 IP · 复制 SSH · 终端直连（非 macOS 自动复制） · 打开面板 · 强刷 · 设置 · 逐层关闭 |

---

## CFSMX 效率生态套件

Web 面板 + AI MCP + 桌面快捷入口三位一体：

| 组件 | 定位 | 仓库 / 入口 |
| --- | --- | --- |
| **CFSMX** | 基于 CFSM 扩展的 Cloudflare Workers 零成本自建 VPS 监控面板，内置全功能读写 API、随路权限探测、DDNS、CMDB 与 **AI MCP** 接口 | [tanpengsccd/CF-Server-Monitor](https://github.com/tanpengsccd/CF-Server-Monitor) |
| **cfsm-utools-plugin** | 本项目：uTools 桌面毫秒级秒搜与双模管理助手（全功能适配 CFSMX，向后兼容原版 CFSM 只读/基础功能） | [tanpengsccd/cfsm-utools-plugin](https://github.com/tanpengsccd/cfsm-utools-plugin) |
| **emerald-light** | CFSMX 已验证配套清透绿高对比浅色主题，与本插件视觉语言一脉相承（第三方原版 CFSM 皮肤兼容性见 CFSMX README） | 内置于 CFSMX 主题生态 |

---

## 本地构建与打包 `.upx`

```bash
npm ci && npm run build
npm run typecheck && npm test && npm run selfcheck
# 在 uTools 开发者工具中选择 dist/plugin.json 即可离线运行或打包 .upx
```

> 商店提交文案、审核自查清单与开发期 `plugin.dev.json` 说明见 [docs/utools-store-listing.md](./docs/utools-store-listing.md)。

## License

[MIT](./LICENSE)
