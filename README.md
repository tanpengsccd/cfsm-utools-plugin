<div align="center">

<img src="public/logo.png" width="72" height="72" alt="CFSMX × uTools 插件 Logo" />

# CFSMX × uTools 插件

<p>
  <img src="https://img.shields.io/badge/Version-v0.2.0-087566?style=flat-square" alt="v0.2.0" />
  <img src="https://img.shields.io/badge/uTools-v7%20%26%20v8-11a489?style=flat-square" alt="uTools v7 & v8" />
  <img src="https://img.shields.io/badge/Preload-Zero--Dep-059669?style=flat-square" alt="Zero-Dep Preload" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563eb?style=flat-square" alt="MIT License" /></a>
</p>

呼出 uTools 毫秒级秒搜、编辑与操控你的 **[CFSMX](https://github.com/tanpengsccd/CFSMX)** / CFSM 节点——只读速查 × 全能读写，一套搞定。

<img src="docs/screenshots/hero-split-dashboard.png" alt="CFSMX × uTools 插件主看板左暗右亮斜线实景" />

<sub>左暗黑 · 右浅色斜线实景（同一窗口原生双主题 · 100% 脱敏演示数据）</sub>

</div>

## 30 秒上手

1. 打开你的 **[CFSMX](https://github.com/tanpengsccd/CFSMX)**（或原版 CFSM）自建面板。
2. 在插件填写面板地址 → 点击 **「申请只读 / 读写 Token ↗」** 跳面板预填签发 → 测通保存（默认自动识别系统代理）。
3. 呼出 uTools 敲 `sm 日本` / `vps` 秒搜卡片、一键 SSH、编辑节点与同步 DDNS。

## 核心亮点

- **`< 1 ms` 秒搜 & CF 免费额度友好**：本地拼音 / IP / DDNS 模糊检索 + 主框 `onMainPush` 直出；本地快照 + 30s SWR + 弱 ETag 304，零后台常驻轮询。
- **只读兼容 × 读写双模**：`read` 令牌安全速查，写按钮带锁标柔和锁定并支持一键升级；`full` 令牌解锁新增即装、4 分区编辑、DDNS 同步与全量排序。
- **防误删 10 秒可撤回**：非原生删除弹窗内置探针卸载命令 + 节点名短语解锁 + 可配 **10 秒安全撤回倒计时**（倒计时内撤回 0 服务端请求）。
- **明文零依赖 Preload & 系统代理**：CommonJS `preload.js` 仅用 Node 16 内置模块，自动识别 macOS / Windows 系统代理与 HTTP / SOCKS5，凭据仅落本机 `0600` 文件。

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/screenshots/feature-dualmode-split.png" alt="左暗黑只读锁定一键升级 · 右浅色读写四分区编辑" /><br /><sub><b>只读锁定 × 读写编辑</b>：锁标知会一键升级 / 4 分区编辑抽屉</sub></td>
    <td width="50%" align="center"><img src="docs/screenshots/feature-safety-split.png" alt="左暗黑防误删十秒撤回 · 右浅色首次引导与系统代理检测" /><br /><sub><b>防误删 × 自动代理</b>：短语解锁 10s 撤回 / 系统代理自动测通</sub></td>
  </tr>
</table>

<details>
<summary>⌨️ 指令与核心快捷键速查</summary>

| 类别 | 指令 / 按键（Win/Linux 用 `Ctrl` 替 `⌘`） | 作用 |
| --- | --- | --- |
| **uTools 指令** | `VPS` / `SM` / `CFSM` / `服务器监控` | 打开节点卡片面板并自动聚焦搜索框 |
| **主框秒搜** | `vps <词>` / `sm <词>` / `cfsm <词>` | 主框实时推送最多 6 条摘要（支持拼音、`@offline`、`g:` 等） |
| **设置直达** | `VPS设置` / `SM设置` / `CFSM设置` | 直达插件设置（地址、Token、代理与偏好） |
| **浏览与聚焦** | `↑ ↓ ← →` · `Enter` · `Space`/`⌘I` · `/`/`⌘K` | 切换卡片 · 默认复制 IP · 开关详情抽屉 · 聚焦搜索 |
| **管理与常用** | `e`/`d`/`c`/`s` · `Alt+↑/↓` · `⌘T` · `r`/`⌘R` · `⌘,` · `Esc` | 编辑/DDNS/安装命令/SSH · 调序 · 终端直连 · 强刷 · 设置 · 关闭 |

</details>

<details>
<summary>🛠️ 本地构建与打包 .upx</summary>

```bash
npm ci && npm run build
npm run typecheck && npm test && npm run selfcheck
# 在 uTools 开发者工具选择 dist/plugin.json 即可离线运行或打包 .upx
```

</details>

---

- 📖 **完整功能说明、代理排障与快捷键手册** → [docs/GUIDE.md](./docs/GUIDE.md)
- 🏪 **uTools 插件市场提交文案与自查清单** → [docs/utools-store-listing.md](./docs/utools-store-listing.md)
- 🌐 **配套生态**：[CFSMX 面板](https://github.com/tanpengsccd/CFSMX)（基于 CFSM 扩展，含 API / MCP / OAuth 2.1）· `emerald-light` 配套主题 · [MIT License](./LICENSE)
