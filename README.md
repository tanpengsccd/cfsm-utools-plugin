# cfsm-utools-plugin

在 uTools 输入 `VPS`、`SM` 或 `CFSM`，用本地快照查看 CF-Server-Monitor 节点。主框通过 `onMainPush` 同步展示最多 6 条结果，选中即可查看详情。

- 搜索支持中文、拼音首字母、IP、DDNS、分组、厂商和备注。试试 `VPS xg cn2`、`SM @offline` 或 `CFSM 192.0.2.11`。
- 按在线状态、到期、流量和 DDNS 漂移筛选，查看三网延迟、丢包与资产信息。
- 主框搜索或进入插件时先显示缓存，超过冷却时间（默认 30 秒）再静默同步。隐藏期间不轮询。
- 主题可跟随系统或固定为浅色、深色。回车动作和操作后自动隐藏可在设置中调整。

## 快速开始

1. 在 CFSM 后台签发 `scope: 'read'` 的 `cfsm_*` 只读 API Token。
2. 在项目目录运行 `npm ci` 和 `npm run build`，在 uTools 开发者工具中加载 `dist/plugin.json`。即使显示 `[dev]`，此清单也直接加载本地 `index.html`，无需启动服务器。更新后重新构建并重新加载清单。
3. 输入 `CFSM`，直接在首次接入页填写面板地址（例如 `https://panel.example.com`）和只读 Token，填写地址后也可以点击「一键申请只读 Token ↗」。测试连接通过后点击「保存并进入主页面」。修改地址、Token、User-Agent、代理或超时后需要重新测试，只改偏好可以直接保存。
4. 输入 `VPS` 查看节点。配置和快照仅保存在本机插件数据目录，不写入 uTools 云同步数据库。文件为明文，支持 POSIX 权限的系统使用 `0600`。

「网络代理与高级设置」默认跟随系统代理，未检测到时直连。也可选择直连或自定义 HTTP、HTTPS、SOCKS5、SOCKS5H 代理。请求超时默认 8 秒，可设为 3–30 秒。

等待期间可取消测试，核对走线与代理端口后重试。遇到 HTTP 403 请检查 Token 权限和站点放行的 User-Agent。

请保留完整的 `dist/` 目录。`dist/package.json` 将 `preload.js` 声明为 CommonJS，避免旧版宿主继承仓库根目录的 ES 模块设置。若出现「Preload 桥接未加载」，请重新构建并加载完整目录，查看诊断卡片和开发者工具控制台中的错误。

## 热重载调试

仅在开发时运行 `npm run dev` 并保持进程运行，在开发者工具中选择仓库根目录的 `plugin.dev.json`。它使用 `http://127.0.0.1:5173` 和 `public/` 下的预加载脚本及图标。若工具限定文件名为 `plugin.json`，可将该清单临时复制为根目录的 `plugin.json` 再导入。停止调试后切回 `dist/plugin.json`。

## 快捷键

Windows 和 Linux 使用 Ctrl 代替 ⌘。输入框编辑时保留原生按键行为。

| 按键 | 操作 |
| --- | --- |
| ↑ ↓ ← → | 在卡片之间移动 |
| Enter | 执行默认动作，初始为复制主 IP |
| Space / ⌘I | 切换详情 |
| ⌘C / ⌘Shift+C | 无选区时复制 IP / 强制复制 IP |
| ⌘S | 复制 SSH 命令 |
| ⌘T | macOS 终端直连，其他平台或启动失败时复制命令 |
| ⌘O | 打开节点面板 |
| ⌘R | 强制刷新 |
| ⌘, | 打开设置 |
| Escape | 依次关闭设置、详情 |

## 本地开发与验证

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run selfcheck
```

使用 `npm run dev` 在浏览器预览脱敏演示数据。演示环境模拟连接测试，终端操作仅复制命令，请勿输入真实凭据。
