import { buildMockSnapshot, createMockBridge } from '../src/lib/mockBridge';
import { normalizeSnapshot } from '../src/lib/normalizer';
import { buildSearchIndex, buildPushIndex } from '../src/lib/search';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CfsmBridge } from '../src/types/bridge';

interface PreloadExports {
  DEFAULT_CONFIG: Record<string, unknown>;
  DEFAULT_USER_AGENT: string;
  REGION_ALIASES: Record<string, string>;
  validateBaseUrl: (raw: string) => { ok: boolean; value?: string; errorCode?: string };
  validateProxyUrl: (raw: string) => { ok: boolean; value?: string; errorCode?: string; parsed?: { sanitizedUrl: string } | null };
  validateSshTarget: (target: unknown) => { ok: boolean; errorCode?: string };
  buildSshCommand: (validated: { alias: string; user: string; host: string; port: number }) => string;
  parseMacScutilProxy: (stdout: string) => {
    source: string;
    httpProxy: string;
    httpsProxy: string;
    socksProxy: string;
    exceptions: string[];
    excludeSimpleHostnames: boolean;
  };
  parseWindowsRegProxy: (stdout: string) => {
    source: string;
    httpProxy: string;
    httpsProxy: string;
    socksProxy: string;
    exceptions: string[];
    excludeSimpleHostnames: boolean;
  };
  shouldBypassProxy: (
    target: string | URL,
    options?: { exceptions?: string[]; excludeSimpleHostnames?: boolean } | string[],
  ) => boolean;
  createBridge: (deps?: Record<string, unknown>) => CfsmBridge;
}

function loadPreloadCommonJs(fakeWindow?: Record<string, unknown>, requireFn?: (id: string) => unknown): {
  exports: PreloadExports;
  windowObj: Record<string, unknown> | undefined;
} {
  const preloadPath = path.resolve(process.cwd(), 'public/preload.js');
  const code = fs.readFileSync(preloadPath, 'utf8');
  const localRequire = createRequire(preloadPath);
  const mod = { exports: {} as PreloadExports };
  const wrapper = `(function(exports, require, module, __filename, __dirname, window) {\n${code}\n})`;
  const script = new vm.Script(wrapper, { filename: preloadPath });
  const fn = script.runInThisContext();
  fn(mod.exports, requireFn ?? localRequire, mod, preloadPath, path.dirname(preloadPath), fakeWindow);
  return { exports: mod.exports, windowObj: fakeWindow };
}

describe('public/preload.js CommonJS bridge', () => {
  let preload: PreloadExports;
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let routeHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  let requestLog: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders }>;

  beforeAll(async () => {
    const loaded = loadPreloadCommonJs(undefined);
    preload = loaded.exports;

    routeHandler = (_req, res) => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }));
    };

    server = http.createServer((req, res) => {
      requestLog.push({ method: req.method || 'GET', url: req.url || '', headers: req.headers });
      routeHandler(req, res);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to start test HTTP server');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfsm-preload-test-'));
    requestLog = [];
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists settings under userData on older hosts without a plugin path', () => {
    const getPath = vi.fn(() => tmpDir);
    const bridge = preload.createBridge({ utoolsApi: { getPath } });
    const dir = path.join(tmpDir, '.cfsm-utools-plugin');
    expect(bridge.getPlatform().localDataPath).toBe(dir);
    expect(getPath).toHaveBeenCalledWith('userData');
    expect(bridge.saveConfig({ theme: 'dark' }).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'config.json'))).toBe(true);
    expect(bridge.loadConfig().theme).toBe('dark');
    expect(bridge.copyText('test')).toBe(false);
    expect(bridge.openExternal('https://example.com').ok).toBe(false);
    const unavailable = () => { throw new Error('unsupported'); };
    const legacy = preload.createBridge({
      utoolsApi: { getPluginLocalDataPath: unavailable, getPath, isDarkColors: unavailable },
    });
    expect(legacy.getPlatform().isDarkColors).toBe(false);
    expect(legacy.loadConfig().theme).toBe('dark');
    expect(preload.createBridge({ utoolsApi: {} }).getPlatform().localDataPath)
      .toBe(path.join(os.homedir(), '.cfsm-utools-plugin'));
  });

  it('mounts only frozen window.cfsmBridge when evaluated in Electron-like window context', () => {
    const mockUtools = {
      isMacOS: () => true,
      isWindows: () => false,
      isLinux: () => false,
      isDarkColors: () => true,
      isDev: () => true,
      getPluginLocalDataPath: () => tmpDir,
      copyText: vi.fn(),
      shellOpenExternal: vi.fn(),
    };
    const fakeWindow: Record<string, unknown> = { utools: mockUtools };
    const loaded = loadPreloadCommonJs(fakeWindow);
    expect(loaded.exports).toEqual({});

    expect(Object.keys(fakeWindow).sort()).toEqual(['cfsmBridge', 'utools']);
    expect(Object.isFrozen(fakeWindow.cfsmBridge)).toBe(true);
    const bridge = fakeWindow.cfsmBridge as CfsmBridge;
    expect(bridge.loadConfig()).toEqual(preload.DEFAULT_CONFIG);
    expect(bridge.loadSnapshot()).toBeNull();
    expect(bridge.getPlatform()).toEqual({
      isMacOS: true,
      isWindows: false,
      isLinux: false,
      isDarkColors: true,
      isDev: true,
      localDataPath: tmpDir,
    });
  });

  it('supports delayed host injection and reports module initialization errors', () => {
    const win: Record<string, unknown> = {};
    loadPreloadCommonJs(win);
    win.utools = { getPluginLocalDataPath: () => tmpDir };
    expect((win.cfsmBridge as CfsmBridge).getPlatform().localDataPath).toBe(tmpDir);
    const failed = {};
    loadPreloadCommonJs(failed, (id) => { throw new Error('Unavailable: ' + id); });
    expect(failed).toEqual({ __cfsmPreloadError: 'Unavailable: fs' });
  });

  it('reads defaults, validates and persists config.json with 0o600 permissions, and recovers from corruption', () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir });

    // 首次读取返回默认配置
    const initial = bridge.loadConfig();
    expect(initial.baseUrl).toBe('');
    expect(initial.refreshCooldownSec).toBe(30);
    expect(initial.ddnsRefreshIntervalSec).toBe(600);

    // 拒绝非法 URL、内嵌凭据、查询参数
    expect(bridge.saveConfig({ baseUrl: 'ftp://panel.example.com' }).ok).toBe(false);
    expect(bridge.saveConfig({ baseUrl: 'javascript:alert(1)' }).ok).toBe(false);
    expect(bridge.saveConfig({ baseUrl: 'https://user:pass@panel.example.com' }).ok).toBe(false);
    expect(bridge.saveConfig({ baseUrl: 'https://panel.example.com?foo=bar' }).ok).toBe(false);

    // 合法保存：自动去掉末尾斜杠、夹取刷新与 DDNS 间隔
    const saved = bridge.saveConfig({
      baseUrl: 'https://panel.example.com///',
      apiToken: 'cfsm_demo_readonly_token_placeholder',
      refreshCooldownSec: 5,
      ddnsRefreshIntervalSec: 999999,
      theme: 'dark',
      defaultAction: 'details',
      autoHideAfterAction: true,
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.config.baseUrl).toBe('https://panel.example.com');
      expect(saved.config.refreshCooldownSec).toBe(30);
      expect(saved.config.ddnsRefreshIntervalSec).toBe(86400);
    }

    expect(bridge.loadConfig()).toMatchObject({
      theme: 'dark',
      defaultAction: 'details',
      autoHideAfterAction: true,
    });
    const configFile = path.join(tmpDir, 'config.json');
    expect(fs.existsSync(configFile)).toBe(true);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(configFile).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // 损坏 JSON 安全回退默认值
    fs.writeFileSync(configFile, '{broken-json', 'utf8');
    expect(bridge.loadConfig().baseUrl).toBe('');

    // 允许空字符串清除 baseUrl
    const cleared = bridge.saveConfig({ baseUrl: '' });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.config.baseUrl).toBe('');
  });

  it('fetchSnapshot handles CONFIG_MISSING, gzip 200 + DDNS merge, 304 ETag, and force refresh', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir });

    const missing = await bridge.fetchSnapshot();
    expect(missing.ok).toBe(false);
    expect(missing.errorCode).toBe('CONFIG_MISSING');

    bridge.saveConfig({
      baseUrl,
      apiToken: 'cfsm_demo_readonly_token_placeholder',
      customUserAgent: 'CFSM-Test-UA/1.0',
    });

    const sampleServers = [
      {
        id: '11111111-1111-4111-8111-111111111101',
        name: '香港测试节点',
        is_online: true,
        cpu: 15.2,
        ip_v4_address: '192.0.2.10',
      },
    ];
    const sampleDdns = [
      {
        server_id: '11111111-1111-4111-8111-111111111101',
        enabled: true,
        domain: 'hk01.example.com',
        domains: ['hk01.example.com'],
        ip_drifted: false,
      },
    ];

    routeHandler = (req, res) => {
      if (req.url?.startsWith('/api/v1/servers')) {
        if (req.headers['if-none-match'] === 'W/"etag-v1"') {
          res.writeHead(304, { ETag: 'W/"etag-v1"' });
          res.end();
          return;
        }
        const payload = JSON.stringify({
          ok: true,
          data: { total: 1, compact: false, servers: sampleServers },
        });
        const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'));
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Encoding': 'gzip',
          ETag: 'W/"etag-v1"',
        });
        res.end(gz);
        return;
      }
      if (req.url === '/api/v1/ddns') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, data: { global_enabled: true, items: sampleDdns } }));
        return;
      }
      res.writeHead(404).end();
    };

    // 首次拉取：gzip 解压 + 顺带拉取 DDNS
    const first = await bridge.fetchSnapshot();
    expect(first.ok).toBe(true);
    expect(first.notModified).toBe(false);
    expect(first.snapshot?.rawServers).toHaveLength(1);
    expect(first.snapshot?.ddnsItems).toHaveLength(1);
    expect(first.snapshot?.etag).toBe('W/"etag-v1"');
    expect(requestLog[0]?.headers.authorization).toBe('Bearer cfsm_demo_readonly_token_placeholder');
    expect(requestLog[0]?.headers['user-agent']).toBe('CFSM-Test-UA/1.0');
    expect(requestLog[0]?.url).toContain('view=card');
    expect(requestLog[0]?.url).toContain('include_ddns=true');

    // 本地 snapshot.json 同步可读且支持 clearCache
    expect(bridge.loadSnapshot()?.rawServers).toHaveLength(1);

    // 二次拉取：携带 If-None-Match 命中 304 Not Modified
    requestLog = [];
    const second = await bridge.fetchSnapshot();
    expect(second.ok).toBe(true);
    expect(second.notModified).toBe(true);
    expect(second.snapshot?.rawServers).toHaveLength(1);
    expect(requestLog).toHaveLength(1);
    expect(requestLog[0]?.headers['if-none-match']).toBe('W/"etag-v1"');

    // force=true：跳过 If-None-Match 并附带 refresh=true
    requestLog = [];
    const forced = await bridge.fetchSnapshot({ force: true });
    expect(forced.ok).toBe(true);
    expect(forced.notModified).toBe(false);
    expect(requestLog[0]?.headers['if-none-match']).toBeUndefined();
    expect(requestLog[0]?.url).toContain('refresh=true');

    // 清除缓存
    expect(bridge.clearCache().ok).toBe(true);
    expect(bridge.loadSnapshot()).toBeNull();
  });

  it('fetchSnapshot skips secondary /api/v1/ddns when inline ddns is returned, and degrades gracefully on DDNS failure', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir });
    bridge.saveConfig({ baseUrl, apiToken: 'cfsm_demo_readonly_token_placeholder' });

    // 场景 A：未来 CFSM 在 /api/v1/servers 中内嵌 ddns
    routeHandler = (req, res) => {
      if (req.url?.startsWith('/api/v1/servers')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            data: {
              total: 1,
              servers: [
                {
                  id: 'srv-inline',
                  name: '内嵌 DDNS 节点',
                  is_online: true,
                  ddns: { enabled: true, domain: 'node01.example.com', ip_drifted: false },
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(500).end();
    };

    const inlineRes = await bridge.fetchSnapshot();
    expect(inlineRes.ok).toBe(true);
    expect(inlineRes.snapshot?.meta.inlineDdns).toBe(true);
    expect(requestLog.some((r) => r.url === '/api/v1/ddns')).toBe(false);

    // 场景 B：当前 CFSM 未内嵌 ddns，且 /api/v1/ddns 返回 500 -> 主列表仍成功并带 warnings
    bridge.clearCache();
    requestLog = [];
    routeHandler = (req, res) => {
      if (req.url?.startsWith('/api/v1/servers')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { total: 1, servers: [{ id: 'srv-1', name: '节点 1', is_online: true }] } }));
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'internal_error', message: 'DDNS error' } }));
    };

    const degradedRes = await bridge.fetchSnapshot({ force: true });
    expect(degradedRes.ok).toBe(true);
    expect(degradedRes.snapshot?.rawServers).toHaveLength(1);
    expect(degradedRes.warnings.length).toBeGreaterThan(0);
  });

  it('classifies 401 AUTH_FAILED, HTML WAF_BLOCKED, 429 RATE_LIMITED, and TIMEOUT accurately', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir, minTimeoutMs: 50, timeoutMs: 120 });
    bridge.saveConfig({ baseUrl, apiToken: 'cfsm_demo_readonly_token_placeholder' });

    // 401 JSON
    routeHandler = (_req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'invalid_api_token', message: 'Invalid token' } }));
    };
    expect((await bridge.fetchSnapshot()).errorCode).toBe('AUTH_FAILED');

    // 403 HTML Cloudflare Turnstile WAF
    routeHandler = (_req, res) => {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'cf-mitigated': 'challenge' });
      res.end('<!DOCTYPE html><html><body>Just a moment... cf-turnstile</body></html>');
    };
    expect((await bridge.fetchSnapshot()).errorCode).toBe('WAF_BLOCKED');

    // 429 Rate limit
    routeHandler = (_req, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '15' });
      res.end(JSON.stringify({ ok: false, error: { code: 'rate_limited', message: 'Too many requests' } }));
    };
    expect((await bridge.fetchSnapshot()).errorCode).toBe('RATE_LIMITED');

    // Timeout
    routeHandler = (_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { servers: [] } }));
        }
      }, 400);
    };
    expect((await bridge.fetchSnapshot()).errorCode).toBe('TIMEOUT');
  });

  it('testConnection probes compact endpoint and tokenMeta without mutating config.json or snapshot.json', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir });
    routeHandler = (req, res) => {
      if (req.url === '/api/v1/servers?compact=true') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'X-CFSM-Token-Scope': 'read',
        });
        res.end(
          JSON.stringify({
            ok: true,
            data: {
              total: 2,
              compact: true,
              servers: [
                { id: '1', name: 'A', is_online: true },
                { id: '2', name: 'B', is_online: false },
              ],
            },
          }),
        );
        return;
      }
      if (req.url === '/api/v1/me') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-CFSM-Token-Scope': 'read' });
        res.end(
          JSON.stringify({
            ok: true,
            data: {
              kind: 'api_token',
              name: 'uTools Read',
              scope: 'read',
              expires_at: null,
              capabilities: { can_read: true, can_mutate: false, can_manage_credentials: false },
            },
          }),
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }));
    };

    const result = await bridge.testConnection({
      baseUrl: `${baseUrl}/`,
      apiToken: 'cfsm_demo_readonly_token_placeholder',
    });

    expect(result.ok).toBe(true);
    expect(result.serverCount).toBe(2);
    expect(result.onlineCount).toBe(1);
    expect(result.tokenMeta).toMatchObject({ scope: 'read', source: 'me', name: 'uTools Read', canMutate: false });
    expect(requestLog[0]?.url).toBe('/api/v1/servers?compact=true');
    expect(fs.existsSync(path.join(tmpDir, 'config.json'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'snapshot.json'))).toBe(false);
  });

  it('openExternal strictly allows http/https and rejects dangerous protocols', () => {
    const shellOpenExternal = vi.fn();
    const bridge = preload.createBridge({
      localDataDir: tmpDir,
      utoolsApi: { shellOpenExternal },
    });

    expect(bridge.openExternal('https://panel.example.com/server/1').ok).toBe(true);
    expect(shellOpenExternal).toHaveBeenCalledWith('https://panel.example.com/server/1');

    expect(bridge.openExternal('file:///etc/passwd').ok).toBe(false);
    expect(bridge.openExternal('javascript:alert(1)').ok).toBe(false);
    expect(bridge.openExternal('data:text/html,<h1>hi</h1>').ok).toBe(false);
    expect(shellOpenExternal).toHaveBeenCalledTimes(1);
  });

  it('openSshTerminal blocks command injection and invokes osascript safely on macOS', async () => {
    const execFileMock = vi.fn((_cmd, _args, _opts, cb) => cb(null, '', ''));
    const copyTextMock = vi.fn();

    const macBridge = preload.createBridge({
      localDataDir: tmpDir,
      platform: 'darwin',
      execFile: execFileMock,
      utoolsApi: { copyText: copyTextMock },
    });

    // 注入拦截测试
    const badTargets = [
      { host: '192.0.2.1; rm -rf /' },
      { host: '$(whoami).example.com' },
      { host: '192.0.2.1`id`' },
      { host: '-oProxyCommand=sh' },
      { alias: 'hk;cat /etc/passwd' },
      { alias: '-oPermitLocalCommand=yes' },
      { user: 'root&&id', host: '192.0.2.1' },
      { host: '192.0.2.1', port: 70000 },
      { host: '192.0.2.1', port: 0 },
      {},
    ];

    for (const target of badTargets) {
      const res = await macBridge.openSshTerminal(target);
      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe('INVALID_SSH_TARGET');
    }
    expect(execFileMock).not.toHaveBeenCalled();

    // macOS 安全拉起
    const okRes = await macBridge.openSshTerminal({
      host: '192.0.2.11',
      port: 2222,
      user: 'ops',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.launched).toBe(true);
    expect(okRes.command).toBe('ssh -p 2222 ops@192.0.2.11');
    expect(execFileMock).toHaveBeenCalledTimes(1);
    const [bin, args, opts] = execFileMock.mock.calls[0];
    expect(bin).toBe('osascript');
    expect(opts.shell).toBe(false);
    expect(args[args.length - 1]).toBe('ssh -p 2222 ops@192.0.2.11');

    // 非 macOS 平台降级复制命令
    const winBridge = preload.createBridge({
      localDataDir: tmpDir,
      platform: 'win32',
      utoolsApi: { copyText: copyTextMock },
    });
    const winRes = await winBridge.openSshTerminal({ alias: 'hk-cn2' });
    expect(winRes.ok).toBe(true);
    expect(winRes.launched).toBe(false);
    expect(winRes.copied).toBe(true);
    expect(winRes.command).toBe('ssh hk-cn2');
    expect(copyTextMock).toHaveBeenCalledWith('ssh hk-cn2');
  });

  function pushHost() {
    const onMainPush = vi.fn();
    const win = { utools: { onMainPush, getPluginLocalDataPath: () => tmpDir } };
    const bridge = loadPreloadCommonJs(win).windowObj!.cfsmBridge as CfsmBridge;
    expect(onMainPush).toHaveBeenCalledTimes(1);
    const [push, select] = onMainPush.mock.calls[0];
    return { bridge, push, select, win };
  }

  it('registers synchronously, reads the local index and consumes selections once', () => {
    const { bridge, push, select, win } = pushHost();
    const [guide] = push({ payload: 'sm 日本' });
    expect(guide._cfsmAction).toBe('open-settings');
    expect(select({ option: guide })).toBe(true);
    expect(bridge.consumePendingSelection?.()?.action).toBe('open-settings');
    bridge.saveConfig({ baseUrl, apiToken: 'demo' });
    const searchIndex = Array.from({ length: 9 }, (_, i) => ({
      id: String(i), name: '东京-' + i, region: '日本', group: 'BGP', ip: '192.0.2.10',
      isOnline: i !== 2, isHidden: i === 0, cpu: 4, ramPercent: 38, trafficPercent: 42,
      daysUntilExpire: 12, pinyinFull: 'dongjing', pinyinInitials: 'dj', netIn: 1024, netOut: 2048,
      ddns: 'jp.example.com', latency: '电信 42ms',
    }));
    fs.writeFileSync(path.join(tmpDir, 'snapshot.json'), JSON.stringify({
      sourceBaseUrl: baseUrl, fetchedAt: Date.now(), rawServers: [], searchIndex,
    }));
    const rows = push({ payload: 'SM 日本 DJ' });
    expect(rows).toHaveLength(6);
    expect(rows[0].text).toBe('🟢 东京-1 ｜ CPU 4% · RAM 38% · 流量 42% · 192.0.2.10 · 12天到期');
    expect(rows[0].title).toContain('↑ 2 KB/s ↓ 1 KB/s · DDNS jp.example.com · 电信 42ms · 回车打开卡片详情');
    expect(rows[1].text).toContain('🔴 东京-2 ｜ 离线');
    expect(select({ option: rows[1] })).toBe(true);
    expect(win).toHaveProperty('__cfsmPendingMainPushSelection.serverId', '2');
    expect(bridge.consumePendingSelection?.()).toMatchObject({ serverId: '2', query: '日本 DJ' });
    expect(bridge.consumePendingSelection?.()).toBeNull();
    expect(push({ payload: 'cfsm dongjing missing' })).toEqual([
      {
        icon: 'logo.png',
        text: '未找到匹配「dongjing missing」的节点 · 回车进入插件查看全部',
        title: '按回车打开 CFSM 完整卡片视图',
        _cfsmAction: 'open-search',
      },
    ]);
    bridge.saveConfig({ showHiddenServers: true });
    expect(push({ payload: 'vps dongjing BGP' })[0]._cfsmServerId).toBe('0');
    expect(requestLog).toHaveLength(0);
  });

  it('reads the frontend pinyin index after a cold restart and honors hidden preferences', () => {
    const { bridge } = pushHost();
    const snapshot = { ...buildMockSnapshot(), sourceBaseUrl: baseUrl };
    bridge.saveConfig({ baseUrl, apiToken: 'demo' });
    fs.writeFileSync(path.join(tmpDir, 'snapshot.json'), JSON.stringify(snapshot));
    bridge.saveSearchCache!(buildPushIndex(buildSearchIndex(normalizeSnapshot(snapshot))), snapshot);
    expect(bridge.loadSnapshot()?.searchIndex).toHaveLength(8);
    const { push } = pushHost();
    expect(push({ payload: 'sm 日本' })[0].text).toContain('东京');
    expect(push({ payload: 'sm dj dongjing jp-edge' })[0].text).toContain('东京');
    expect(push({ payload: 'sm @offline' })[0].text).toContain('离线');
    expect(push({ payload: 'sm 台北' })).toEqual([
      {
        icon: 'logo.png',
        text: '未找到匹配「台北」的节点 · 回车进入插件查看全部',
        title: '按回车打开 CFSM 完整卡片视图',
        _cfsmAction: 'open-search',
      },
    ]);
    bridge.saveConfig({ showHiddenServers: true });
    expect(push({ payload: 'sm 台北' })).toHaveLength(1);
    expect(push({ payload: 'sm 台北' })[0]._cfsmServerId).toBeDefined();
  });

  it.each([true, false])('returns before background HTTP and deduplicates refresh (cached %s)', async (cached) => {
    const { bridge, push } = pushHost();
    bridge.saveConfig({ baseUrl, apiToken: 'demo' });
    if (cached) fs.writeFileSync(path.join(tmpDir, 'snapshot.json'), JSON.stringify({
      sourceBaseUrl: baseUrl, fetchedAt: 1, rawServers: [{ id: 'old', name: '日本' }],
    }));
    let respond!: () => void;
    routeHandler = (_, res) => {
      respond = () => res.end(JSON.stringify({ servers: [{ id: 'new', name: '日本', ddns: {} }] }));
    };
    const first = push({ payload: 'sm 日本' });
    expect(first[0]).toMatchObject(cached ? { _cfsmServerId: 'old' } : { _cfsmAction: 'open-search' });
    expect(requestLog).toHaveLength(0);
    await vi.waitFor(() => expect(requestLog).toHaveLength(1));
    expect(push({ payload: 'sm 日本' })).toEqual(first);
    const joined = bridge.fetchSnapshot({ force: false });
    respond();
    await joined;
    expect(push({ payload: 'sm 日本' })[0]._cfsmServerId).toBe('new');
    expect(requestLog).toHaveLength(1);
  });

  it('supports backward-compatible proxy and timeout config fields with strict validation', () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir, env: {} });
    // 兼容旧版 config.json（无 proxyMode / proxyUrl / requestTimeoutSec）
    fs.writeFileSync(
      path.join(tmpDir, 'config.json'),
      JSON.stringify({
        baseUrl: 'https://panel.example.com',
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        requestTimeoutMs: 12000,
      }),
      'utf8',
    );
    const loaded = bridge.loadConfig();
    expect(loaded.proxyMode).toBe('system');
    expect(loaded.proxyUrl).toBe('');
    expect(loaded.requestTimeoutSec).toBe(12);
    expect(loaded.requestTimeoutMs).toBe(12000);

    // 校验自定义代理协议与空地址拒绝
    expect(bridge.saveConfig({ proxyMode: 'custom', proxyUrl: '' }).ok).toBe(false);
    expect(bridge.saveConfig({ proxyUrl: 'ftp://127.0.0.1:8080' }).ok).toBe(false);
    expect(bridge.saveConfig({ proxyUrl: 'http://127.0.0.1:0' }).ok).toBe(false);
    expect(bridge.saveConfig({ proxyUrl: 'http://127.0.0.1:6152/path' }).ok).toBe(false);

    // 合法自定义代理与超时秒数夹取（3..30）
    const saved = bridge.saveConfig({
      proxyMode: 'custom',
      proxyUrl: '  socks5://127.0.0.1:6153  ',
      requestTimeoutSec: 45,
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.config.proxyMode).toBe('custom');
      expect(saved.config.proxyUrl).toBe('socks5://127.0.0.1:6153');
      expect(saved.config.requestTimeoutSec).toBe(30);
      expect(saved.config.requestTimeoutMs).toBe(30000);
    }

    const clampedLow = bridge.saveConfig({ requestTimeoutSec: 1 });
    expect(clampedLow.ok).toBe(true);
    if (clampedLow.ok) {
      expect(clampedLow.config.requestTimeoutSec).toBe(3);
      expect(clampedLow.config.requestTimeoutMs).toBe(3000);
    }
  });

  it('enforces wall-clock hard timeout on hanging TCP/TLS connections and releases sockets', async () => {
    const closedSockets: boolean[] = [];
    const activeSockets = new Set<net.Socket>();
    const blackhole = net.createServer((sock) => {
      activeSockets.add(sock);
      sock.resume();
      sock.on('close', () => {
        activeSockets.delete(sock);
        closedSockets.push(true);
      });
    });
    await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', () => resolve()));
    const port = (blackhole.address() as net.AddressInfo).port;

    try {
      const bridge = preload.createBridge({
        localDataDir: tmpDir,
        minTimeoutMs: 50,
        timeoutMs: 220,
        env: {},
        platform: 'linux',
      });

      // HTTP 挂起（模拟 SYN/首包黑洞）
      const t0 = Date.now();
      const httpRes = await bridge.testConnection({
        baseUrl: `http://127.0.0.1:${port}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      const httpElapsed = Date.now() - t0;
      expect(httpRes.ok).toBe(false);
      expect(httpRes.errorCode).toBe('TIMEOUT');
      expect(httpRes.routeLabel).toBe('直连');
      expect(httpRes.message).toContain('请求超时');
      expect(httpRes.message).toContain('直连');
      expect(httpElapsed).toBeLessThan(1200);

      // HTTPS TLS 握手挂死（必须 1x deadline 中断，绝不放大至 2x）
      const t1 = Date.now();
      const tlsRes = await bridge.testConnection({
        baseUrl: `https://127.0.0.1:${port}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      const tlsElapsed = Date.now() - t1;
      expect(tlsRes.ok).toBe(false);
      expect(tlsRes.errorCode).toBe('TIMEOUT');
      expect(tlsElapsed).toBeLessThan(1200);

      await vi.waitFor(() => expect(closedSockets.length).toBeGreaterThanOrEqual(2));
    } finally {
      for (const s of activeSockets) s.destroy();
      await new Promise<void>((resolve) => blackhole.close(() => resolve()));
    }
  });

  it('enforces wall-clock deadline on slow-drip responses and redirect chains', async () => {
    const timers: NodeJS.Timeout[] = [];
    let hop1Hit = false;
    let hop2Hit = false;
    const dripServer = http.createServer((req, res) => {
      if (req.url?.startsWith('/redir-start/')) {
        hop1Hit = true;
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(302, { Location: '/redir-hop2/api/v1/servers?compact=true' });
            res.end();
          }
        }, 120);
        timers.push(timer);
        return;
      }
      if (req.url?.startsWith('/redir-hop2/')) {
        hop2Hit = true;
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: { servers: [] } }));
          }
        }, 250);
        timers.push(timer);
        return;
      }
      // 慢滴流：立即写头并每 40ms 滴 1 字节
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{');
      const iv = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(iv);
          return;
        }
        res.write(' ');
      }, 40);
      timers.push(iv);
      res.on('close', () => clearInterval(iv));
    });
    await new Promise<void>((resolve) => dripServer.listen(0, '127.0.0.1', () => resolve()));
    const dripPort = (dripServer.address() as net.AddressInfo).port;

    try {
      const bridge = preload.createBridge({
        localDataDir: tmpDir,
        minTimeoutMs: 50,
        timeoutMs: 220,
        env: {},
        platform: 'linux',
      });

      const t0 = Date.now();
      const dripRes = await bridge.testConnection({
        baseUrl: `http://127.0.0.1:${dripPort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      const dripElapsed = Date.now() - t0;
      expect(dripRes.ok).toBe(false);
      expect(dripRes.errorCode).toBe('TIMEOUT');
      expect(dripElapsed).toBeLessThan(1000);

      // 重定向链累计超时受同一 wall-clock deadline 管控（120ms + 250ms > 220ms）
      const t1 = Date.now();
      const redirRes = await bridge.testConnection({
        baseUrl: `http://127.0.0.1:${dripPort}/redir-start`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      expect(hop1Hit).toBe(true);
      expect(hop2Hit).toBe(true);
      expect(redirRes.errorCode).toBe('TIMEOUT');
      expect(Date.now() - t1).toBeLessThan(1000);
    } finally {
      for (const t of timers) clearInterval(t);
      await new Promise<void>((resolve) => dripServer.close(() => resolve()));
    }
  });

  it('supports cancelTestConnection, re-entrant test cancellation, and force fetchSnapshot preemption', async () => {
    const activeSockets = new Set<net.Socket>();
    const blackhole = net.createServer((sock) => {
      activeSockets.add(sock);
      sock.resume();
      sock.on('close', () => activeSockets.delete(sock));
    });
    await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', () => resolve()));
    const blackholePort = (blackhole.address() as net.AddressInfo).port;

    try {
      const bridge = preload.createBridge({
        localDataDir: tmpDir,
        minTimeoutMs: 50,
        timeoutMs: 5000,
        env: {},
        platform: 'linux',
      });

      expect(bridge.cancelTestConnection()).toBe(false);

      // 1. 主动取消挂起中的 testConnection
      const started = Date.now();
      const pendingTest = bridge.testConnection({
        baseUrl: `http://127.0.0.1:${blackholePort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(bridge.cancelTestConnection()).toBe(true);
      expect(bridge.cancelTestConnection()).toBe(false);
      const cancelledRes = await pendingTest;
      expect(cancelledRes.ok).toBe(false);
      expect(cancelledRes.errorCode).toBe('CANCELLED');
      expect(cancelledRes.message).toBe('已取消连接测试');
      expect(Date.now() - started).toBeLessThan(800);

      // 2. 重入 testConnection 自动取消上一次挂起测试
      routeHandler = (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { servers: [{ id: '1', is_online: true }] } }));
      };
      const firstHanging = bridge.testConnection({
        baseUrl: `http://127.0.0.1:${blackholePort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      await new Promise((r) => setTimeout(r, 30));
      const secondOk = await bridge.testConnection({
        baseUrl,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      const firstResult = await firstHanging;
      expect(firstResult.errorCode).toBe('CANCELLED');
      expect(secondOk.ok).toBe(true);
      expect(secondOk.serverCount).toBe(1);

      // 3. fetchSnapshot({ force: true }) 抢占挂起中的后台刷新
      bridge.saveConfig({
        baseUrl: `http://127.0.0.1:${blackholePort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'direct',
      });
      const bgHanging = bridge.fetchSnapshot({ force: false });
      await new Promise((r) => setTimeout(r, 30));
      bridge.saveConfig({ baseUrl, proxyMode: 'direct' });
      const forcedOk = await bridge.fetchSnapshot({ force: true, includeDdns: false });
      const bgResult = await bgHanging;
      expect(bgResult.ok).toBe(false);
      expect(bgResult.errorCode).toBe('CANCELLED');
      expect(forcedOk.ok).toBe(true);
      expect(forcedOk.snapshot?.rawServers).toHaveLength(1);
    } finally {
      for (const s of activeSockets) s.destroy();
      await new Promise<void>((resolve) => blackhole.close(() => resolve()));
    }
  });

  it('routes HTTP and HTTPS requests through HTTP CONNECT and RFC 1928 SOCKS5 (ATYP=0x03) proxies without leaking credentials', async () => {
    const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfsm-tls-test-'));
    const keyPath = path.join(certDir, 'key.pem');
    const certPath = path.join(certDir, 'cert.pem');
    childProcess.execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath,
      '-days', '1',
      '-subj', '/CN=panel.example.com',
      '-addext', 'subjectAltName=DNS:panel.example.com,IP:127.0.0.1',
    ], { stdio: 'ignore' });
    const tlsKey = fs.readFileSync(keyPath);
    const tlsCert = fs.readFileSync(certPath);

    let observedSni = '';
    const httpsServer = https.createServer({ key: tlsKey, cert: tlsCert }, (req, res) => {
      observedSni = (req.socket as { servername?: string }).servername || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        data: { total: 2, compact: true, servers: [{ id: 'tls-1', is_online: true }, { id: 'tls-2', is_online: false }] },
      }));
    });
    await new Promise<void>((resolve) => httpsServer.listen(0, '127.0.0.1', () => resolve()));
    const httpsPort = (httpsServer.address() as net.AddressInfo).port;
    const httpTargetPort = (server.address() as net.AddressInfo).port;

    routeHandler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, data: { total: 1, compact: true, servers: [{ id: 'http-1', is_online: true }] } }));
    };

    // 1. 本地临时 HTTP + CONNECT 代理桩（支持 Basic Proxy-Authorization）
    const httpProxyLog: Array<{ method: string; url: string; proxyAuth?: string }> = [];
    const proxySockets = new Set<{ destroy: () => void }>();
    const httpProxy = http.createServer((req, res) => {
      httpProxyLog.push({
        method: req.method || '',
        url: req.url || '',
        proxyAuth: req.headers['proxy-authorization'],
      });
      const parsed = new URL(req.url || 'http://127.0.0.1');
      const upstream = http.request({
        hostname: '127.0.0.1',
        port: Number(parsed.port) || httpTargetPort,
        path: `${parsed.pathname}${parsed.search}`,
        method: req.method,
        headers: req.headers,
        agent: false,
      }, (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      });
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
    });
    httpProxy.on('connection', (sock) => {
      proxySockets.add(sock);
      sock.on('close', () => proxySockets.delete(sock));
    });
    httpProxy.on('connect', (req, clientSocket, head) => {
      proxySockets.add(clientSocket);
      httpProxyLog.push({
        method: 'CONNECT',
        url: req.url || '',
        proxyAuth: req.headers['proxy-authorization'],
      });
      const expectedAuth = 'Basic ' + Buffer.from('proxyuser:secretpass').toString('base64');
      if (req.headers['proxy-authorization'] && req.headers['proxy-authorization'] !== expectedAuth) {
        clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        return;
      }
      const targetPort = Number((req.url || '').split(':').pop()) || httpsPort;
      const upstream = net.connect(targetPort, '127.0.0.1', () => {
        proxySockets.add(upstream);
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      upstream.on('close', () => {
        proxySockets.delete(upstream);
        clientSocket.destroy();
      });
      clientSocket.on('error', () => upstream.destroy());
      clientSocket.on('close', () => {
        proxySockets.delete(clientSocket);
        upstream.destroy();
      });
    });
    await new Promise<void>((resolve) => httpProxy.listen(0, '127.0.0.1', () => resolve()));
    const httpProxyPort = (httpProxy.address() as net.AddressInfo).port;

    // 2. 本地临时 RFC 1928 / RFC 1929 SOCKS5 代理桩（记录 ATYP 与域名）
    const socksLog: Array<{ atyp: number; host: string; port: number; authUser?: string }> = [];
    const socksSockets = new Set<net.Socket>();
    const socksServer = net.createServer((client) => {
      socksSockets.add(client);
      client.on('close', () => socksSockets.delete(client));
      let stage: 'greeting' | 'auth' | 'request' | 'tunnel' = 'greeting';
      let buf = Buffer.alloc(0);
      let authUser: string | undefined;

      const onData = (chunk: Buffer) => {
        if (stage === 'tunnel') return;
        buf = Buffer.concat([buf, chunk]);

        if (stage === 'greeting') {
          if (buf.length < 2) return;
          const nMethods = buf[1];
          if (buf.length < 2 + nMethods) return;
          const methods = Array.from(buf.subarray(2, 2 + nMethods));
          buf = buf.subarray(2 + nMethods);
          if (methods.includes(0x02)) {
            stage = 'auth';
            client.write(Buffer.from([0x05, 0x02]));
          } else {
            stage = 'request';
            client.write(Buffer.from([0x05, 0x00]));
          }
        }

        if (stage === 'auth') {
          if (buf.length < 2) return;
          const uLen = buf[1];
          if (buf.length < 2 + uLen + 1) return;
          const pLen = buf[2 + uLen];
          if (buf.length < 2 + uLen + 1 + pLen) return;
          authUser = buf.subarray(2, 2 + uLen).toString('utf8');
          const pass = buf.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
          buf = buf.subarray(3 + uLen + pLen);
          if (authUser === 'socksuser' && pass === 'sockspass') {
            stage = 'request';
            client.write(Buffer.from([0x01, 0x00]));
          } else {
            client.end(Buffer.from([0x01, 0x01]));
            return;
          }
        }

        if (stage === 'request') {
          if (buf.length < 4) return;
          const atyp = buf[3];
          let host = '';
          let offset = 4;
          if (atyp === 0x03) {
            if (buf.length < 5) return;
            const len = buf[4];
            if (buf.length < 5 + len + 2) return;
            host = buf.subarray(5, 5 + len).toString('utf8');
            offset = 5 + len;
          } else if (atyp === 0x01) {
            if (buf.length < 10) return;
            host = Array.from(buf.subarray(4, 8)).join('.');
            offset = 8;
          } else {
            client.end();
            return;
          }
          const port = buf.readUInt16BE(offset);
          const leftover = buf.subarray(offset + 2);
          socksLog.push({ atyp, host, port, authUser });

          stage = 'tunnel';
          client.removeListener('data', onData);
          const upstream = net.connect(port, '127.0.0.1', () => {
            socksSockets.add(upstream);
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            if (leftover.length) upstream.write(leftover);
            upstream.pipe(client);
            client.pipe(upstream);
          });
          upstream.on('error', () => client.destroy());
          upstream.on('close', () => {
            socksSockets.delete(upstream);
            client.destroy();
          });
          client.on('error', () => upstream.destroy());
          client.on('close', () => upstream.destroy());
        }
      };

      client.on('data', onData);
    });
    await new Promise<void>((resolve) => socksServer.listen(0, '127.0.0.1', () => resolve()));
    const socksPort = (socksServer.address() as net.AddressInfo).port;

    try {
      const bridge = preload.createBridge({
        localDataDir: tmpDir,
        tlsCa: tlsCert,
        env: {},
        platform: 'linux',
      });

      // A. HTTP 目标经 HTTP 代理（绝对 URI + Basic 认证，凭据不外泄）
      const httpViaProxy = await bridge.testConnection({
        baseUrl: `http://panel.example.com:${httpTargetPort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'custom',
        proxyUrl: `http://proxyuser:secretpass@127.0.0.1:${httpProxyPort}`,
      });
      expect(httpViaProxy.ok).toBe(true);
      expect(httpViaProxy.serverCount).toBe(1);
      expect(httpViaProxy.routeLabel).toBe(`自定义代理 http://127.0.0.1:${httpProxyPort}`);
      expect(httpViaProxy.routeLabel).not.toContain('proxyuser');
      expect(httpViaProxy.routeLabel).not.toContain('secretpass');
      expect(httpProxyLog[0]?.url).toContain(`http://panel.example.com:${httpTargetPort}/api/v1/servers?compact=true`);
      expect(httpProxyLog[0]?.proxyAuth).toContain('Basic ');

      // B. HTTPS 目标经 HTTP CONNECT 隧道（校验真实 TLS SNI = panel.example.com）
      observedSni = '';
      const httpsViaConnect = await bridge.testConnection({
        baseUrl: `https://panel.example.com:${httpsPort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'custom',
        proxyUrl: `http://proxyuser:secretpass@127.0.0.1:${httpProxyPort}`,
      });
      expect(httpsViaConnect.ok).toBe(true);
      expect(httpsViaConnect.serverCount).toBe(2);
      expect(httpsViaConnect.onlineCount).toBe(1);
      expect(httpsViaConnect.routeLabel).toBe(`自定义代理 http://127.0.0.1:${httpProxyPort}`);
      expect(observedSni).toBe('panel.example.com');
      expect(httpProxyLog.some((e) => e.method === 'CONNECT' && e.url === `panel.example.com:${httpsPort}`)).toBe(true);

      // C. HTTP 目标经 SOCKS5 代理（无认证，校验 ATYP = 0x03 域名传递）
      const httpViaSocks = await bridge.testConnection({
        baseUrl: `http://panel.example.com:${httpTargetPort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'custom',
        proxyUrl: `socks5://127.0.0.1:${socksPort}`,
      });
      expect(httpViaSocks.ok).toBe(true);
      expect(httpViaSocks.routeLabel).toBe(`自定义代理 socks5://127.0.0.1:${socksPort}`);
      expect(socksLog[0]).toMatchObject({ atyp: 0x03, host: 'panel.example.com', port: httpTargetPort });

      // D. HTTPS 目标经带 RFC 1929 认证的 SOCKS5 代理（校验 ATYP = 0x03 + SNI + 脱敏）
      observedSni = '';
      const httpsViaSocks = await bridge.testConnection({
        baseUrl: `https://panel.example.com:${httpsPort}`,
        apiToken: 'cfsm_demo_readonly_token_placeholder',
        proxyMode: 'custom',
        proxyUrl: `socks5://socksuser:sockspass@127.0.0.1:${socksPort}`,
      });
      expect(httpsViaSocks.ok).toBe(true);
      expect(httpsViaSocks.serverCount).toBe(2);
      expect(observedSni).toBe('panel.example.com');
      expect(httpsViaSocks.routeLabel).toBe(`自定义代理 socks5://127.0.0.1:${socksPort}`);
      expect(httpsViaSocks.routeLabel).not.toContain('socksuser');
      expect(httpsViaSocks.routeLabel).not.toContain('sockspass');
      const httpsSocksEntry = socksLog.find((entry) => entry.port === httpsPort && entry.authUser === 'socksuser');
      expect(httpsSocksEntry).toMatchObject({
        atyp: 0x03,
        host: 'panel.example.com',
        port: httpsPort,
        authUser: 'socksuser',
      });
    } finally {
      for (const s of proxySockets) s.destroy();
      for (const s of socksSockets) s.destroy();
      httpProxy.closeAllConnections?.();
      httpsServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
      await new Promise<void>((resolve) => httpProxy.close(() => resolve()));
      await new Promise<void>((resolve) => socksServer.close(() => resolve()));
      fs.rmSync(certDir, { recursive: true, force: true });
    }
  });

  it('parses macOS scutil & Windows reg proxy outputs, evaluates bypass rules, and caches getSystemProxyInfo', async () => {
    const macOutput = `
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : 169.254/16
    3 : localhost
    4 : *.local
    5 : .corp.example.com
  }
  ExcludeSimpleHostnames : 1
  HTTPEnable : 1
  HTTPPort : 6152
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 6152
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 6153
  SOCKSProxy : 127.0.0.1
}
`;
    const parsedMac = preload.parseMacScutilProxy(macOutput);
    expect(parsedMac.source).toBe('macos-scutil');
    expect(parsedMac.httpProxy).toBe('http://127.0.0.1:6152');
    expect(parsedMac.httpsProxy).toBe('http://127.0.0.1:6152');
    expect(parsedMac.socksProxy).toBe('socks5://127.0.0.1:6153');
    expect(parsedMac.excludeSimpleHostnames).toBe(true);
    expect(parsedMac.exceptions).toEqual([
      '127.0.0.1',
      '192.168.0.0/16',
      '169.254/16',
      'localhost',
      '*.local',
      '.corp.example.com',
    ]);

    // 绕过规则判断：ExcludeSimpleHostnames、ExceptionsList、IP/CIDR/通配符
    expect(preload.shouldBypassProxy('http://intranet:8080', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('http://localhost:3000', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('http://127.0.0.1:8080', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('http://192.168.8.9', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('http://169.254.12.34', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('https://nas.local', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('https://api.corp.example.com', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('https://corp.example.com', parsedMac)).toBe(true);
    expect(preload.shouldBypassProxy('https://panel.example.com', parsedMac)).toBe(false);
    expect(preload.shouldBypassProxy('http://198.51.100.1', parsedMac)).toBe(false);
    expect(preload.shouldBypassProxy('http://127.0.0.5', { exceptions: ['127.*'] })).toBe(true);
    expect(preload.shouldBypassProxy('http://[::1]:8080', { exceptions: ['::1'] })).toBe(true);
    expect(preload.shouldBypassProxy('http://[fd00::1]:8080', { exceptions: ['fc00::/7'] })).toBe(true);

    // Windows 注册表解析
    const winRegOutput = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891
    ProxyOverride    REG_SZ    localhost;127.*;<local>
`;
    const parsedWin = preload.parseWindowsRegProxy(winRegOutput);
    expect(parsedWin.source).toBe('windows-reg');
    expect(parsedWin.httpProxy).toBe('http://127.0.0.1:7890');
    expect(parsedWin.httpsProxy).toBe('http://127.0.0.1:7890');
    expect(parsedWin.socksProxy).toBe('socks5://127.0.0.1:7891');
    expect(parsedWin.excludeSimpleHostnames).toBe(true);
    expect(preload.shouldBypassProxy('http://127.0.0.9', parsedWin)).toBe(true);

    // getSystemProxyInfo：环境变量优先并脱敏凭据
    const envBridge = preload.createBridge({
      localDataDir: tmpDir,
      platform: 'darwin',
      env: { HTTPS_PROXY: 'http://alice:supersecret@127.0.0.1:7890' },
    });
    const envInfo = await envBridge.getSystemProxyInfo();
    expect(envInfo).toEqual({
      detected: true,
      proxyUrl: 'http://127.0.0.1:7890',
      protocol: 'http',
      source: 'env',
      summary: '环境变量代理 http://127.0.0.1:7890',
    });
    expect(envInfo.summary).not.toContain('alice');
    expect(envInfo.summary).not.toContain('supersecret');

    // getSystemProxyInfo：macOS scutil 异步探测 + 10s 缓存 + force 刷新
    const scutilExecMock = vi.fn((_cmd, _args, opts, cb) => {
      expect(opts.shell).toBe(false);
      cb(null, macOutput, '');
    });
    const macBridge = preload.createBridge({
      localDataDir: tmpDir,
      platform: 'darwin',
      env: {},
      execFile: scutilExecMock,
    });
    const info1 = await macBridge.getSystemProxyInfo();
    const info2 = await macBridge.getSystemProxyInfo();
    expect(info1.detected).toBe(true);
    expect(info1.source).toBe('macos-scutil');
    expect(info1.proxyUrl).toBe('http://127.0.0.1:6152');
    expect(info2).toEqual(info1);
    expect(scutilExecMock).toHaveBeenCalledTimes(1);
    await macBridge.getSystemProxyInfo({ force: true });
    expect(scutilExecMock).toHaveBeenCalledTimes(2);
  });

  it('registers onMainPush idempotently after delayed window.utools injection and supports full region aliases + DDNS merge', () => {
    const domListeners: Array<() => void> = [];
    const fakeWindow: Record<string, unknown> = {
      addEventListener: (_evt: string, fn: () => void) => domListeners.push(fn),
    };
    loadPreloadCommonJs(fakeWindow);
    const bridge = fakeWindow.cfsmBridge as CfsmBridge;

    // 注入前调用返回 false
    expect(bridge.ensureMainPush?.()).toBe(false);

    // 延迟注入 window.utools 后调用 ensureMainPush 成功且幂等
    const onMainPush = vi.fn();
    fakeWindow.utools = {
      onMainPush,
      getPluginLocalDataPath: () => tmpDir,
    };
    expect(bridge.ensureMainPush?.()).toBe(true);
    expect(bridge.ensureMainPush?.()).toBe(true);
    // 即使 DOMContentLoaded 稍后触发也不会重复注册
    for (const fn of domListeners) fn();
    expect(onMainPush).toHaveBeenCalledTimes(1);

    const [push, select] = onMainPush.mock.calls[0];
    bridge.saveConfig({ baseUrl, apiToken: 'cfsm_demo_readonly_token_placeholder' });

    // 写入无 searchIndex 的原始快照（含独立 ddnsItems）验证 fromRaw 地区别名与 DDNS 合并
    fs.writeFileSync(
      path.join(tmpDir, 'snapshot.json'),
      JSON.stringify({
        sourceBaseUrl: baseUrl,
        fetchedAt: Date.now(),
        rawServers: [
          { id: 'srv-de', name: 'EU-Node-1', region: 'DE', is_online: true, ip_v4_address: '198.51.100.55' },
          { id: 'srv-tr', name: 'TR-Edge', region: 'TR', is_online: true, ip_v4_address: '203.0.113.77' },
          { id: 'srv-sg', name: 'SG-Core', region: 'SG', is_online: true, ip_v4_address: '192.0.2.33' },
        ],
        ddnsItems: [
          { server_id: 'srv-de', enabled: true, domain: 'de01.example.com', domains: ['de01.example.com'], ip_drifted: true },
        ],
      }),
    );

    // 仅响应 cfsm-quick-search / cfsm-search，忽略其他 feature code
    expect(push({ code: 'cfsm-settings', payload: 'sm 德国' })).toEqual([]);
    expect(push({ code: 'cfsm-quick-search', payload: 'sm 法兰克福' })[0]._cfsmServerId).toBe('srv-de');
    expect(push({ code: 'cfsm-quick-search', payload: 'sm 土耳其' })[0]._cfsmServerId).toBe('srv-tr');
    expect(push({ code: 'cfsm-search', payload: 'sm 新加坡' })[0]._cfsmServerId).toBe('srv-sg');
    expect(push({ code: 'cfsm-quick-search', payload: 'sm de01.example.com' })[0]._cfsmServerId).toBe('srv-de');
    expect(push({ code: 'cfsm-quick-search', payload: 'sm @drifted' })[0]._cfsmServerId).toBe('srv-de');

    // 无命中时返回兜底提示项，且选中后进入插件主搜索页
    const fallback = push({ code: 'cfsm-quick-search', payload: 'sm nonexistent-xyz' });
    expect(fallback).toEqual([
      {
        icon: 'logo.png',
        text: '未找到匹配「nonexistent-xyz」的节点 · 回车进入插件查看全部',
        title: '按回车打开 CFSM 完整卡片视图',
        _cfsmAction: 'open-search',
      },
    ]);
    expect(select({ option: fallback[0] })).toBe(true);
    expect(bridge.consumePendingSelection?.()).toMatchObject({
      action: 'open-search',
      query: 'nonexistent-xyz',
    });

    // 验证 DOMContentLoaded 自动补注册路径（未手动调用 ensureMainPush）
    const domOnlyListeners: Array<() => void> = [];
    const domWin: Record<string, unknown> = {
      addEventListener: (_evt: string, fn: () => void) => domOnlyListeners.push(fn),
    };
    loadPreloadCommonJs(domWin);
    const domOnMainPush = vi.fn();
    domWin.utools = { onMainPush: domOnMainPush, getPluginLocalDataPath: () => tmpDir };
    expect(domOnMainPush).toHaveBeenCalledTimes(0);
    for (const fn of domOnlyListeners) fn();
    expect(domOnMainPush).toHaveBeenCalledTimes(1);
    expect((domWin.cfsmBridge as CfsmBridge).ensureMainPush?.()).toBe(true);
    expect(domOnMainPush).toHaveBeenCalledTimes(1);
  });

  it('implements 4-level token capability probing (header/304 -> /api/v1/me -> MCP tools/list -> 403 fallback)', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir });
    bridge.saveConfig({
      baseUrl,
      apiToken: 'cfsm_demo_token_placeholder_probe',
      proxyMode: 'direct',
    });

    // Level 1: fetchSnapshot 200 与 304 随路解析 X-CFSM-Token-Scope，0 额外请求并持久化到 config.json
    let headerScope = 'full';
    routeHandler = (req, res) => {
      if (req.url?.startsWith('/api/v1/servers')) {
        if (req.headers['if-none-match'] === 'W/"s-v1"') {
          res.writeHead(304, { ETag: 'W/"s-v1"', 'X-CFSM-Token-Scope': headerScope });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          ETag: 'W/"s-v1"',
          'X-CFSM-Token-Scope': headerScope,
        });
        res.end(JSON.stringify({ ok: true, data: { total: 1, servers: [{ id: 's1', name: 'N1', ddns: {} }] } }));
        return;
      }
      res.writeHead(404).end();
    };

    const snap1 = await bridge.fetchSnapshot();
    expect(snap1.ok).toBe(true);
    expect(snap1.tokenMeta).toMatchObject({ scope: 'full', source: 'header', canMutate: true });
    expect(bridge.loadConfig().tokenScope).toBe('full');
    expect(requestLog).toHaveLength(1);

    // 304 Not Modified 也随路感知权限变更（full -> read），0 额外请求
    requestLog = [];
    headerScope = 'read';
    const snap304 = await bridge.fetchSnapshot();
    expect(snap304.ok).toBe(true);
    expect(snap304.notModified).toBe(true);
    expect(snap304.tokenMeta).toMatchObject({ scope: 'read', source: 'header', canMutate: false });
    expect(bridge.loadConfig().tokenScope).toBe('read');
    expect(requestLog).toHaveLength(1);

    // Level 2: probeTokenMeta 优先调用 GET /api/v1/me（不打 /mcp）
    requestLog = [];
    routeHandler = (req, res) => {
      if (req.url === '/api/v1/me') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-CFSM-Token-Scope': 'full' });
        res.end(JSON.stringify({
          ok: true,
          data: {
            kind: 'api_token',
            name: 'uTools CFSM Write',
            token_prefix: 'cfsm_demo_to...',
            scope: 'full',
            expires_at: '2027-01-01T00:00:00Z',
            capabilities: { can_read: true, can_mutate: true, can_manage_credentials: false },
          },
        }));
        return;
      }
      res.writeHead(404).end();
    };
    const meProbe = await bridge.probeTokenMeta();
    expect(meProbe.ok).toBe(true);
    if (meProbe.ok) {
      expect(meProbe.data).toMatchObject({
        scope: 'full',
        source: 'me',
        name: 'uTools CFSM Write',
        expiresAt: '2027-01-01T00:00:00Z',
        canRead: true,
        canMutate: true,
        canManageCredentials: false,
      });
    }
    expect(requestLog.map((r) => r.url)).toEqual(['/api/v1/me']);
    expect(bridge.loadConfig().tokenScope).toBe('full');

    // Level 3a: 旧版 CFSM /api/v1/me 返回 404 -> 降级 POST /mcp tools/list（22 工具含 cfsm_update_server -> full）
    requestLog = [];
    let mcpTools = [
      { name: 'cfsm_list_servers' },
      { name: 'cfsm_update_server' },
    ];
    routeHandler = (req, res) => {
      if (req.url === '/api/v1/me') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }));
        return;
      }
      if (req.url === '/mcp' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          expect(parsed).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: mcpTools } }));
        });
        return;
      }
      res.writeHead(404).end();
    };

    const mcpFull = await bridge.probeTokenMeta();
    expect(mcpFull.ok).toBe(true);
    if (mcpFull.ok) {
      expect(mcpFull.data).toMatchObject({ scope: 'full', source: 'mcp', canMutate: true });
    }
    expect(requestLog.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/v1/me', 'POST /mcp']);

    // Level 3b: 旧版 MCP 仅返回只读工具（9 工具不含写工具）-> read
    mcpTools = [{ name: 'cfsm_list_servers' }, { name: 'cfsm_get_overview' }];
    const mcpRead = await bridge.probeTokenMeta();
    expect(mcpRead.ok).toBe(true);
    if (mcpRead.ok) {
      expect(mcpRead.data).toMatchObject({ scope: 'read', source: 'mcp', canMutate: false });
    }

    // testConnection：响应头已有 X-CFSM-Token-Scope 且 /api/v1/me 404 时直接以头为准，绝不打 /mcp
    requestLog = [];
    routeHandler = (req, res) => {
      if (req.url === '/api/v1/servers?compact=true') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-CFSM-Token-Scope': 'full' });
        res.end(JSON.stringify({ ok: true, data: { servers: [{ id: '1', is_online: true }] } }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }));
    };
    const tcWithHeader = await bridge.testConnection({
      baseUrl,
      apiToken: 'cfsm_demo_token_placeholder_probe',
      proxyMode: 'direct',
    });
    expect(tcWithHeader.ok).toBe(true);
    expect(tcWithHeader.tokenMeta).toMatchObject({ scope: 'full', source: 'header', canMutate: true });
    expect(requestLog.some((r) => r.url === '/mcp')).toBe(false);

    // Level 4: 写接口收到 403 insufficient_scope -> 返回 FORBIDDEN_READONLY 并立即自动降级持久化为 read
    bridge.saveConfig({ tokenScope: 'full' });
    routeHandler = (_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: false,
        error: { code: 'insufficient_scope', message: 'Write permission required' },
      }));
    };
    const denied = await bridge.updateServer('srv-1', { note: 'blocked' });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.code).toBe('FORBIDDEN_READONLY');
      expect(denied.httpStatus).toBe(403);
      expect(denied.tokenMeta).toMatchObject({ scope: 'read', source: 'fallback_403', canMutate: false });
    }
    expect(bridge.loadConfig().tokenScope).toBe('read');
  });

  it('executes POST/PATCH/PUT/DELETE write engine, single-request hydration/create, confirm gate, redirect safety, proxy & hard timeout', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir, minTimeoutMs: 50, timeoutMs: 300 });
    bridge.saveConfig({
      baseUrl,
      apiToken: 'cfsm_demo_full_write_token_placeholder',
      proxyMode: 'direct',
    });

    const receivedBodies: Array<{ method: string; url: string; body: unknown }> = [];
    routeHandler = (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? JSON.parse(raw) : null;
        receivedBodies.push({ method: req.method || '', url: req.url || '', body });

        if (req.method === 'POST' && req.url === '/api/v1/servers') {
          res.writeHead(201, { 'Content-Type': 'application/json', 'X-CFSM-Token-Scope': 'full' });
          res.end(JSON.stringify({
            ok: true,
            data: {
              server: { id: 'srv-new-1', name: body.name, server_group: body.server_group },
              install_command: {
                command: 'curl -fsSL https://raw.example.com/install.sh | bash -s -- --id srv-new-1',
                mode: 'install',
                target_os: body.install_options?.target_os || 'linux',
              },
            },
          }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/servers/srv-with-ddns?include_ddns=true') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: {
              id: 'srv-with-ddns',
              name: '新版含 DDNS 节点',
              asset_meta: { provider: 'ExampleCloud', ssh_port: 2222 },
              ddns: { enabled: true, domains: ['a.example.com'], proxied: false, ttl: 120 },
              probe_health: { degraded: false },
            },
          }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api/v1/servers/srv-legacy?include_ddns=true') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: { id: 'srv-legacy', name: '旧版无 DDNS 字段节点', asset_meta: { provider: 'Legacy' } },
          }));
          return;
        }
        if (req.method === 'PATCH' && req.url === '/api/v1/servers/srv-new-1') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { server: { id: 'srv-new-1', ...body } } }));
          return;
        }
        if (req.method === 'PUT' && req.url === '/api/v1/servers/order') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { ids: body.ids } }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/servers/srv-new-1/agent-command') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: { command: 'bash uninstall.sh', mode: body.mode, target_os: body.target_os },
          }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/agent-command/auto-discovery') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: { command: 'bash auto.sh', mode: 'install', target_os: body.target_os, auto_discovery_enabled: true },
          }));
          return;
        }
        if (req.method === 'PUT' && req.url === '/api/v1/servers/srv-new-1/ddns') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { ddns: { server_id: 'srv-new-1', ...body } } }));
          return;
        }
        if (req.method === 'POST' && req.url === '/api/v1/ddns/sync') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: {
              synced: 1,
              changed: 1,
              failed: 0,
              skipped: 0,
              results: [{ server_id: body.server_id || 'srv-new-1', status: 'updated', changed: true }],
            },
          }));
          return;
        }
        if (req.method === 'DELETE' && req.url === '/api/v1/servers/srv-new-1?confirm=true') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { deleted: true } }));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }));
      });
    };

    // 1. createServer 单请求默认携带 include_install_command=true
    const created = await bridge.createServer({
      name: '大阪新节点',
      server_group: '日本',
      install_options: { target_os: 'docker', auto_update: true },
    });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.data.server.id).toBe('srv-new-1');
      expect(created.data.installCommand?.command).toContain('srv-new-1');
      expect(created.data.installCommand?.targetOs).toBe('docker');
    }
    expect(receivedBodies[0]?.body).toMatchObject({
      name: '大阪新节点',
      include_install_command: true,
      install_options: { target_os: 'docker', auto_update: true },
    });

    // 2. getServerDetail 新版单请求直接拿到 DDNS
    requestLog = [];
    const detailNew = await bridge.getServerDetail('srv-with-ddns');
    expect(detailNew.ok).toBe(true);
    if (detailNew.ok) {
      expect(detailNew.data.ddnsSource).toBe('server_detail');
      expect(detailNew.data.ddns?.domains).toEqual(['a.example.com']);
      expect(detailNew.data.asset_meta?.ssh_port).toBe(2222);
    }
    expect(requestLog).toHaveLength(1);

    // 3. getServerDetail 旧版响应无 ddns -> 自动从本地快照补齐且仅发 1 次请求
    fs.writeFileSync(
      path.join(tmpDir, 'snapshot.json'),
      JSON.stringify({
        schemaVersion: 1,
        sourceBaseUrl: baseUrl,
        fetchedAt: Date.now(),
        ddnsFetchedAt: Date.now(),
        etag: '',
        ddnsGlobalEnabled: true,
        rawServers: [{ id: 'srv-legacy', name: '旧版节点' }],
        ddnsItems: [{ server_id: 'srv-legacy', enabled: true, domains: ['legacy.example.com'] }],
        meta: { total: 1, compact: false, inlineDdns: false },
      }),
    );
    requestLog = [];
    const detailLegacy = await bridge.getServerDetail('srv-legacy');
    expect(detailLegacy.ok).toBe(true);
    if (detailLegacy.ok) {
      expect(detailLegacy.data.ddnsSource).toBe('snapshot_fallback');
      expect(detailLegacy.data.ddns?.domains).toEqual(['legacy.example.com']);
    }
    expect(requestLog).toHaveLength(1);

    // 4. PATCH / PUT / POST agent-command / auto-discovery / DDNS / sync
    expect((await bridge.updateServer('srv-new-1', { note: '已更新', reset_day: 10 })).ok).toBe(true);
    const reordered = await bridge.reorderServers(['srv-new-1', 'srv-legacy']);
    expect(reordered.ok).toBe(true);
    const agentCmd = await bridge.getAgentCommand('srv-new-1', { mode: 'uninstall', target_os: 'linux' });
    expect(agentCmd.ok && agentCmd.data.command).toBe('bash uninstall.sh');
    const autoCmd = await bridge.getAutoDiscoveryCommand({ target_os: 'mac', name: 'MacMini' });
    expect(autoCmd.ok && autoCmd.data.autoDiscoveryEnabled).toBe(true);
    const ddnsSaved = await bridge.updateServerDdns('srv-new-1', {
      enabled: true,
      domains: ['osaka.example.com'],
      record_types: 'both',
      proxied: true,
      ttl: 600,
    });
    expect(ddnsSaved.ok && ddnsSaved.data.ddns.ttl).toBe(1);
    const synced = await bridge.syncDdns({ serverId: 'srv-new-1', force: true });
    expect(synced.ok && synced.data.changedCount).toBe(1);

    // 5. deleteServer 硬校验 confirm === true（未传 true 本地拦截 0 网络请求）
    requestLog = [];
    const blockedDel = await bridge.deleteServer('srv-new-1', false as unknown as true);
    expect(blockedDel.ok).toBe(false);
    if (!blockedDel.ok) expect(blockedDel.code).toBe('VALIDATION_ERROR');
    expect(requestLog).toHaveLength(0);

    const okDel = await bridge.deleteServer('srv-new-1', true);
    expect(okDel.ok && okDel.data.deletedId).toBe('srv-new-1');
    expect(requestLog.map((r) => `${r.method} ${r.url}`)).toEqual(['DELETE /api/v1/servers/srv-new-1?confirm=true']);

    // 6. 写方法禁止跟随 302 跨方法重定向，允许 307 同主机保留方法与请求体
    requestLog = [];
    routeHandler = (req, res) => {
      if (req.url === '/api/v1/servers/redir302') {
        res.writeHead(302, { Location: '/api/v1/servers/target' });
        res.end();
        return;
      }
      if (req.url === '/api/v1/servers/redir307') {
        res.writeHead(307, { Location: '/api/v1/servers/target307' });
        res.end();
        return;
      }
      if (req.url === '/api/v1/servers/target307' && req.method === 'PATCH') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { server: { id: 'target307', ...parsed } } }));
        });
        return;
      }
      res.writeHead(404).end();
    };
    const noFollow302 = await bridge.updateServer('redir302', { note: 'no-follow' });
    expect(noFollow302.ok).toBe(false);
    expect(requestLog.map((r) => r.url)).toEqual(['/api/v1/servers/redir302']);

    requestLog = [];
    const follow307 = await bridge.updateServer('redir307', { note: 'kept-body' });
    expect(follow307.ok).toBe(true);
    if (follow307.ok) expect(follow307.data.server.note).toBe('kept-body');
    expect(requestLog.map((r) => `${r.method} ${r.url}`)).toEqual([
      'PATCH /api/v1/servers/redir307',
      'PATCH /api/v1/servers/target307',
    ]);

    // 7. 写请求挂起黑洞硬超时 & 经 HTTP 代理发送 JSON body
    const blackholeSockets = new Set<net.Socket>();
    const blackhole = net.createServer((s) => {
      blackholeSockets.add(s);
      s.resume();
      s.on('close', () => blackholeSockets.delete(s));
    });
    await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', () => resolve()));
    const bhPort = (blackhole.address() as net.AddressInfo).port;
    const httpProxyLog: string[] = [];
    const writeProxy = http.createServer((req, res) => {
      httpProxyLog.push(`${req.method} ${req.url}`);
      const parsed = new URL(req.url || baseUrl);
      const up = http.request({
        hostname: '127.0.0.1',
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: req.method,
        headers: req.headers,
        agent: false,
      }, (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      });
      req.pipe(up);
    });
    await new Promise<void>((resolve) => writeProxy.listen(0, '127.0.0.1', () => resolve()));
    const writeProxyPort = (writeProxy.address() as net.AddressInfo).port;

    try {
      bridge.saveConfig({ baseUrl: `http://127.0.0.1:${bhPort}`, proxyMode: 'direct' });
      const t0 = Date.now();
      const timedOut = await bridge.createServer({ name: 'Blackhole' });
      expect(timedOut.ok).toBe(false);
      if (!timedOut.ok) expect(timedOut.code).toBe('TIMEOUT');
      expect(Date.now() - t0).toBeLessThan(1200);

      // 通过 HTTP 代理发 PATCH
      routeHandler = (req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { server: { id: 'via-proxy', ...body } } }));
        });
      };
      bridge.saveConfig({
        baseUrl,
        proxyMode: 'custom',
        proxyUrl: `http://127.0.0.1:${writeProxyPort}`,
      });
      const viaProxy = await bridge.updateServer('via-proxy', { note: 'proxied-patch' });
      expect(viaProxy.ok).toBe(true);
      if (viaProxy.ok) expect(viaProxy.data.server.note).toBe('proxied-patch');
      expect(httpProxyLog[0]).toContain('PATCH ');
    } finally {
      for (const s of blackholeSockets) s.destroy();
      writeProxy.closeAllConnections?.();
      await new Promise<void>((resolve) => blackhole.close(() => resolve()));
      await new Promise<void>((resolve) => writeProxy.close(() => resolve()));
    }

    // 8. readClipboardText 纯本地零网络
    requestLog = [];
    const clipBridge = preload.createBridge({
      localDataDir: tmpDir,
      platform: 'darwin',
      execFileSync: vi.fn((cmd) => {
        expect(cmd).toBe('pbpaste');
        return 'cfsm_demo_clipboard_token_placeholder_01';
      }),
    });
    expect(clipBridge.readClipboardText()).toBe('cfsm_demo_clipboard_token_placeholder_01');
    expect(requestLog).toHaveLength(0);
  });

  it('supports dual-scope mockBridge (read vs full) for Phase 2A QA and browser dev', async () => {
    const mock = createMockBridge();

    // 切换到只读态：所有写方法返回 FORBIDDEN_READONLY (403)
    const winRef = (globalThis as { window?: { __CFSM_MOCK_SCOPE__?: string } }).window;
    const prevScope = winRef?.__CFSM_MOCK_SCOPE__;
    try {
      if (winRef) winRef.__CFSM_MOCK_SCOPE__ = 'read';
      else mock.saveConfig({ tokenScope: 'read' });

      const readProbe = await mock.probeTokenMeta();
      expect(readProbe.ok && readProbe.data.scope).toBe('read');

      const roCreate = await mock.createServer({ name: 'ShouldFail' });
      expect(roCreate.ok).toBe(false);
      if (!roCreate.ok) {
        expect(roCreate.code).toBe('FORBIDDEN_READONLY');
        expect(roCreate.httpStatus).toBe(403);
      }
      const roUpdate = await mock.updateServer('11111111-1111-4111-8111-111111111101', { note: 'x' });
      expect(!roUpdate.ok && roUpdate.code).toBe('FORBIDDEN_READONLY');
      const roDel = await mock.deleteServer('11111111-1111-4111-8111-111111111101', true);
      expect(!roDel.ok && roDel.code).toBe('FORBIDDEN_READONLY');
      const roSync = await mock.syncDdns({ force: true });
      expect(!roSync.ok && roSync.code).toBe('FORBIDDEN_READONLY');

      // 切换到读写态：全链路 CRUD + DDNS 同步 + 重排 + 命令生成
      if (winRef) winRef.__CFSM_MOCK_SCOPE__ = 'full';
      else mock.saveConfig({ tokenScope: 'full' });

      const created = await mock.createServer({
        name: 'Mock 新增节点',
        server_group: '测试组',
        install_options: { target_os: 'linux' },
      });
      expect(created.ok).toBe(true);
      const newId = created.ok ? String(created.data.server.id) : '';
      expect(created.ok && created.data.installCommand?.command).toContain(newId);

      const detail = await mock.getServerDetail(newId);
      expect(detail.ok && detail.data.server.name).toBe('Mock 新增节点');

      const updated = await mock.updateServer(newId, {
        note: '已更新备注',
        add_tags: ['新建'],
        asset_meta: { provider: 'MockCloud', ssh_port: 2222 },
      });
      expect(updated.ok && updated.data.server.note).toBe('已更新备注');

      const ddns = await mock.updateServerDdns(newId, {
        enabled: true,
        domains: ['new-node.example.com'],
        record_types: 'both',
        proxied: true,
        ttl: 300,
      });
      expect(ddns.ok && ddns.data.ddns.ttl).toBe(1);

      const syncAll = await mock.syncDdns({ force: true });
      expect(syncAll.ok && syncAll.data.changedCount).toBeGreaterThan(0);

      const reordered = await mock.reorderServers([newId, '11111111-1111-4111-8111-111111111101']);
      expect(reordered.ok).toBe(true);

      const unCmd = await mock.getAgentCommand(newId, { mode: 'uninstall', target_os: 'linux' });
      expect(unCmd.ok && unCmd.data.command).toContain('uninstall');

      const autoCmd = await mock.getAutoDiscoveryCommand({ target_os: 'docker' });
      expect(autoCmd.ok && autoCmd.data.autoDiscoveryEnabled).toBe(true);

      const blockedDel = await mock.deleteServer(newId, false as unknown as true);
      expect(!blockedDel.ok && blockedDel.code).toBe('VALIDATION_ERROR');

      const deleted = await mock.deleteServer(newId, true);
      expect(deleted.ok && deleted.data.deletedId).toBe(newId);
      expect((await mock.getServerDetail(newId)).ok).toBe(false);
    } finally {
      if (winRef) {
        if (prevScope === undefined) delete winRef.__CFSM_MOCK_SCOPE__;
        else winRef.__CFSM_MOCK_SCOPE__ = prevScope;
      }
    }
  });
});
