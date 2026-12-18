import { buildMockSnapshot } from '../src/lib/mockBridge';
import { normalizeSnapshot } from '../src/lib/normalizer';
import { buildSearchIndex, buildPushIndex } from '../src/lib/search';
import fs from 'node:fs';
import http from 'node:http';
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
  validateBaseUrl: (raw: string) => { ok: boolean; value?: string; errorCode?: string };
  validateSshTarget: (target: unknown) => { ok: boolean; errorCode?: string };
  buildSshCommand: (validated: { alias: string; user: string; host: string; port: number }) => string;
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
  let requestLog: Array<{ url: string; headers: http.IncomingHttpHeaders }>;

  beforeAll(async () => {
    const loaded = loadPreloadCommonJs(undefined);
    preload = loaded.exports;

    routeHandler = (_req, res) => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }));
    };

    server = http.createServer((req, res) => {
      requestLog.push({ url: req.url || '', headers: req.headers });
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

  it('testConnection probes compact endpoint without mutating config.json or snapshot.json', async () => {
    const bridge = preload.createBridge({ localDataDir: tmpDir });
    routeHandler = (req, res) => {
      expect(req.url).toBe('/api/v1/servers?compact=true');
      res.writeHead(200, { 'Content-Type': 'application/json' });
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
    };

    const result = await bridge.testConnection({
      baseUrl: `${baseUrl}/`,
      apiToken: 'cfsm_demo_readonly_token_placeholder',
    });

    expect(result.ok).toBe(true);
    expect(result.serverCount).toBe(2);
    expect(result.onlineCount).toBe(1);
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
    expect(push({ payload: 'cfsm dongjing missing' })).toHaveLength(0);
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
    expect(push({ payload: 'sm 台北' })).toHaveLength(0);
    bridge.saveConfig({ showHiddenServers: true });
    expect(push({ payload: 'sm 台北' })).toHaveLength(1);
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
});
