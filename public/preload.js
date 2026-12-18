'use strict';

/**
 * CF-Server-Monitor uTools 插件 Preload 安全桥接层
 *
 * 合规约束：
 * - 明文可读 CommonJS，不经打包、压缩或混淆
 * - 仅使用 Node.js 内置模块与 window.utools，零第三方依赖
 * - 最小暴露原则：仅挂载冻结的 window.cfsmBridge 和一次性主框选择，初始化失败时提供诊断信息
 * - 所有本地配置与快照均保存在插件本地数据目录，不写入 uTools 云同步数据库
 * - 无后台定时轮询、无剪贴板监听、无远程代码执行
 */

// 将模块加载放在错误捕获范围内，同时隔离宿主全局变量。
try {
  const fs = require('fs');
  const path = require('path');
  const http = require('http');
  const https = require('https');
  const zlib = require('zlib');
  const os = require('os');
  const childProcess = require('child_process');
  const URL = require('url').URL;

  const DEFAULT_USER_AGENT = 'CFSM-uTools-Plugin/0.1.0';
  const CONFIG_FILE_NAME = 'config.json';
  const SNAPSHOT_FILE_NAME = 'snapshot.json';
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  const MAX_REDIRECTS = 2;

  const ALLOWED_DEFAULT_ACTIONS = new Set([
    'details',
    'copy-ip',
    'copy-ssh',
    'open-ssh',
    'open-panel',
    'copy-ddns',
  ]);

  const ALLOWED_IP_VERSIONS = new Set(['v4', 'v6']);

  const DEFAULT_CONFIG = Object.freeze({
    baseUrl: '',
    apiToken: '',
    customUserAgent: DEFAULT_USER_AGENT,
    refreshCooldownSec: 30,
    ddnsRefreshIntervalSec: 600,
    requestTimeoutMs: 8000,
    theme: 'system',
    autoHideAfterAction: false,
    defaultAction: 'copy-ip',
    showHiddenServers: false,
    preferredIpVersion: 'v4',
    compactCards: false,
  });

  const SAFE_IDENTIFIER_RE = /^(?!-)[A-Za-z0-9._-]{1,64}$/;
  const SAFE_HOSTNAME_RE = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
  const SAFE_IPV6_RE = /^[0-9A-Fa-f:]{2,45}$/;
  const SHELL_META_RE = /[\s;|&$`()<>\\!\n\r\t'"`{}[\]*?~#]/;

  function stripControlChars(value, maxLen) {
    return String(value ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, maxLen);
  }

  function clampInteger(value, min, max, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    const rounded = Math.round(num);
    if (rounded < min) return min;
    if (rounded > max) return max;
    return rounded;
  }

  function isValidIpv4(value) {
    const parts = String(value || '').split('.');
    if (parts.length !== 4) return false;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return false;
      const num = Number(part);
      if (num < 0 || num > 255) return false;
    }
    return true;
  }

  function isValidIpv6(value) {
    const text = String(value || '');
    if (!SAFE_IPV6_RE.test(text) || !text.includes(':')) return false;
    if (text.includes(':::')) return false;
    const doubleColonParts = text.split('::');
    if (doubleColonParts.length > 2) return false;
    const groups = text.split(':').filter((g) => g.length > 0);
    if (doubleColonParts.length === 1 && groups.length !== 8) return false;
    if (doubleColonParts.length === 2 && groups.length >= 8) return false;
    return groups.every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group));
  }

  function validateBaseUrl(rawValue) {
    const trimmed = stripControlChars(rawValue, 512);
    if (!trimmed) {
      return { ok: true, value: '' };
    }
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      return { ok: false, errorCode: 'INVALID_URL', message: '面板地址格式无效，请输入完整的 http:// 或 https:// 地址' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, errorCode: 'INVALID_URL', message: '面板地址仅支持 http:// 或 https:// 协议' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, errorCode: 'INVALID_URL', message: '面板地址不得包含内嵌用户名或密码' };
    }
    if (parsed.search || parsed.hash) {
      return { ok: false, errorCode: 'INVALID_URL', message: '面板地址不得包含查询参数或锚点片段' };
    }
    const cleanPathname = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${parsed.origin}${cleanPathname}`;
    return { ok: true, value: normalized };
  }

  function validateExternalUrl(rawValue) {
    const trimmed = stripControlChars(rawValue, 2048);
    if (!trimmed) {
      return { ok: false, errorCode: 'INVALID_URL', message: '链接地址不能为空' };
    }
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      return { ok: false, errorCode: 'INVALID_URL', message: '链接地址格式无效' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, errorCode: 'INVALID_URL', message: '仅允许打开 http:// 或 https:// 协议链接' };
    }
    return { ok: true, value: parsed.toString() };
  }

  function validateSshTarget(target) {
    if (!target || typeof target !== 'object') {
      return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 目标参数不能为空' };
    }

    const rawAlias = target.alias === undefined || target.alias === null ? '' : String(target.alias).trim();
    const rawUser = target.user === undefined || target.user === null ? '' : String(target.user).trim();
    const rawHost = target.host === undefined || target.host === null ? '' : String(target.host).trim();

    if (rawAlias) {
      if (SHELL_META_RE.test(rawAlias) || !SAFE_IDENTIFIER_RE.test(rawAlias)) {
        return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 别名包含非法字符' };
      }
    }

    if (rawUser) {
      if (SHELL_META_RE.test(rawUser) || !SAFE_IDENTIFIER_RE.test(rawUser)) {
        return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 用户名包含非法字符' };
      }
    }

    if (rawHost) {
      if (SHELL_META_RE.test(rawHost) || rawHost.startsWith('-')) {
        return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 主机地址包含非法字符' };
      }
      const validHost = isValidIpv4(rawHost) || isValidIpv6(rawHost) || SAFE_HOSTNAME_RE.test(rawHost);
      if (!validHost) {
        return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 主机地址不是合法的域名或 IP' };
      }
    }

    let port = 22;
    if (target.port !== undefined && target.port !== null && target.port !== '') {
      if (typeof target.port === 'string' && !/^\d{1,5}$/.test(target.port.trim())) {
        return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 端口必须是 1..65535 的整数' };
      }
      const parsedPort = Number(target.port);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 端口必须是 1..65535 的整数' };
      }
      port = parsedPort;
    }

    if (!rawAlias && !rawHost) {
      return { ok: false, errorCode: 'INVALID_SSH_TARGET', message: 'SSH 别名与主机地址不能同时为空' };
    }

    return {
      ok: true,
      value: {
        alias: rawAlias,
        user: rawUser,
        host: rawHost,
        port,
      },
    };
  }

  function buildSshCommand(validated) {
    if (validated.alias) {
      return `ssh ${validated.alias}`;
    }
    const parts = ['ssh'];
    if (validated.port && validated.port !== 22) {
      parts.push('-p', String(validated.port));
    }
    const destination = validated.user ? `${validated.user}@${validated.host}` : validated.host;
    parts.push(destination);
    return parts.join(' ');
  }

  // 部分宿主版本缺少接口，或在插件初始化时抛出异常。
  function callHost(api, method, fallback, ...args) {
    try {
      return typeof api?.[method] === 'function' ? api[method](...args) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function resolveLocalDataDir(utoolsApi, overrideDir) {
    if (typeof overrideDir === 'string' && overrideDir) return path.resolve(overrideDir);
    const dir = callHost(utoolsApi, 'getPluginLocalDataPath', null);
    if (typeof dir === 'string' && dir.trim()) return dir;
    const userData = callHost(utoolsApi, 'getPath', null, 'userData');
    const root = typeof userData === 'string' && userData.trim() ? userData : os.homedir();
    return path.join(root, '.cfsm-utools-plugin');
  }

  function ensureDirectory(dirPath) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }

  function writeJsonAtomic(filePath, data, mode) {
    const dirPath = path.dirname(filePath);
    ensureDirectory(dirPath);
    const serialized = JSON.stringify(data, null, 2);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;

    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode });
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpPath, mode);
      }
      try {
        fs.renameSync(tmpPath, filePath);
      } catch (renameErr) {
        if (process.platform === 'win32' && (renameErr.code === 'EPERM' || renameErr.code === 'EXDEV')) {
          fs.copyFileSync(tmpPath, filePath);
          fs.unlinkSync(tmpPath);
        } else {
          throw renameErr;
        }
      }
      if (process.platform !== 'win32') {
        fs.chmodSync(filePath, mode);
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {
        // 忽略临时文件清理失败
      }
      throw err;
    }
  }

  function readJsonSafe(filePath) {
    try {
      if (!fs.existsSync(filePath)) return null;
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw || !raw.trim()) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function normalizeConfigRecord(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const urlResult = validateBaseUrl(src.baseUrl ?? '');
    const baseUrl = urlResult.ok ? urlResult.value : '';
    const apiToken = stripControlChars(src.apiToken ?? '', 512);
    const customUserAgent = stripControlChars(src.customUserAgent ?? '', 160) || DEFAULT_USER_AGENT;
    const refreshCooldownSec = clampInteger(src.refreshCooldownSec, 30, 3600, DEFAULT_CONFIG.refreshCooldownSec);
    const ddnsRefreshIntervalSec = clampInteger(src.ddnsRefreshIntervalSec, 60, 86400, DEFAULT_CONFIG.ddnsRefreshIntervalSec);
    const requestTimeoutMs = clampInteger(src.requestTimeoutMs, 2000, 30000, DEFAULT_CONFIG.requestTimeoutMs);
    const defaultAction = ALLOWED_DEFAULT_ACTIONS.has(src.defaultAction)
      ? src.defaultAction
      : DEFAULT_CONFIG.defaultAction;
    const preferredIpVersion = ALLOWED_IP_VERSIONS.has(src.preferredIpVersion)
      ? src.preferredIpVersion
      : DEFAULT_CONFIG.preferredIpVersion;

    return {
      baseUrl,
      apiToken,
      customUserAgent,
      refreshCooldownSec,
      ddnsRefreshIntervalSec,
      requestTimeoutMs,
      theme: ['light', 'dark'].includes(src.theme) ? src.theme : 'system',
      autoHideAfterAction: Boolean(src.autoHideAfterAction),
      defaultAction,
      showHiddenServers: Boolean(src.showHiddenServers),
      preferredIpVersion,
      compactCards: Boolean(src.compactCards),
    };
  }

  function decompressBuffer(buffer, contentEncoding) {
    const encoding = String(contentEncoding || '').trim().toLowerCase();
    if (!encoding || encoding === 'identity' || buffer.length === 0) {
      return buffer;
    }
    if (encoding === 'gzip' || encoding === 'x-gzip') {
      return zlib.gunzipSync(buffer);
    }
    if (encoding === 'br') {
      return zlib.brotliDecompressSync(buffer);
    }
    if (encoding === 'deflate') {
      try {
        return zlib.inflateSync(buffer);
      } catch (_) {
        return zlib.inflateRawSync(buffer);
      }
    }
    return buffer;
  }

  function isWafOrHtmlResponse(headers, bodyText) {
    const contentType = String(headers['content-type'] || '').toLowerCase();
    const cfMitigated = String(headers['cf-mitigated'] || '').toLowerCase();
    if (cfMitigated.includes('challenge')) return true;

    const trimmed = String(bodyText || '').trim();
    const looksHtml =
      contentType.includes('text/html') ||
      /^<!doctype\s+html/i.test(trimmed) ||
      /^<html[\s>]/i.test(trimmed);

    if (looksHtml) return true;

    const wafMarkers = [
      'cf-turnstile',
      'challenges.cloudflare.com',
      'just a moment...',
      'attention required! | cloudflare',
    ];
    const lower = trimmed.slice(0, 4096).toLowerCase();
    return wafMarkers.some((marker) => lower.includes(marker));
  }

  function extractApiErrorMessage(parsedJson, statusCode) {
    if (parsedJson && typeof parsedJson === 'object') {
      if (parsedJson.error && typeof parsedJson.error === 'object' && parsedJson.error.message) {
        return String(parsedJson.error.message);
      }
      if (typeof parsedJson.message === 'string' && parsedJson.message.trim()) {
        return parsedJson.message.trim();
      }
    }
    return `请求失败（HTTP ${statusCode}）`;
  }

  function performHttpJsonRequest({
    url,
    token,
    userAgent,
    etag,
    timeoutMs,
    minTimeoutMs = 2000,
    redirectCount = 0,
  }) {
    return new Promise((resolve) => {
      let parsedUrl;
      try {
        parsedUrl = new URL(url);
      } catch (_) {
        resolve({
          ok: false,
          status: 0,
          errorCode: 'INVALID_URL',
          message: '请求地址无效',
        });
        return;
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        resolve({
          ok: false,
          status: 0,
          errorCode: 'INVALID_URL',
          message: '仅支持 http/https 请求',
        });
        return;
      }

      const transport = parsedUrl.protocol === 'https:' ? https : http;
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate, br',
        'User-Agent': userAgent || DEFAULT_USER_AGENT,
      };
      if (etag) {
        headers['If-None-Match'] = etag;
      }

      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const req = transport.request(
        parsedUrl,
        {
          method: 'GET',
          headers,
        },
        (res) => {
          const statusCode = res.statusCode || 0;
          const resHeaders = res.headers || {};

          // 仅允许同主机安全重定向（例如 http -> https），避免向第三方泄露 Bearer Token
          if (
            (statusCode === 301 || statusCode === 302 || statusCode === 307 || statusCode === 308) &&
            resHeaders.location &&
            redirectCount < MAX_REDIRECTS
          ) {
            res.resume();
            try {
              const nextUrl = new URL(resHeaders.location, parsedUrl);
              const sameHost = nextUrl.hostname === parsedUrl.hostname;
              const safeProtocol = nextUrl.protocol === 'https:' || nextUrl.protocol === parsedUrl.protocol;
              if (sameHost && safeProtocol) {
                performHttpJsonRequest({
                  url: nextUrl.toString(),
                  token,
                  userAgent,
                  etag,
                  timeoutMs,
                  minTimeoutMs,
                  redirectCount: redirectCount + 1,
                }).then(finish);
                return;
              }
            } catch (_) {
              // 忽略非法跳转并落入常规错误处理
            }
          }

          if (statusCode === 304) {
            res.resume();
            finish({
              ok: true,
              status: 304,
              notModified: true,
              etag: typeof resHeaders.etag === 'string' ? resHeaders.etag : (etag || ''),
              body: null,
            });
            return;
          }

          const chunks = [];
          let totalBytes = 0;

          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              req.destroy();
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'HTTP_ERROR',
                message: '服务端响应体超出安全上限（8MB）',
              });
              return;
            }
            chunks.push(chunk);
          });

          res.on('error', (err) => {
            finish({
              ok: false,
              status: statusCode,
              errorCode: 'NETWORK_ERROR',
              message: `读取响应失败：${err?.message || String(err)}`,
            });
          });

          res.on('end', () => {
            let bodyText = '';
            try {
              const rawBuffer = Buffer.concat(chunks);
              const decodedBuffer = decompressBuffer(rawBuffer, resHeaders['content-encoding']);
              bodyText = decodedBuffer.toString('utf8');
            } catch (decodeErr) {
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'HTTP_ERROR',
                message: `响应解压失败：${decodeErr?.message || String(decodeErr)}`,
              });
              return;
            }

            if (isWafOrHtmlResponse(resHeaders, bodyText)) {
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'WAF_BLOCKED',
                message: '请求被 Cloudflare WAF / Turnstile 或前端页面拦截，请在 WAF 中为 /api/v1/* 放行自定义 User-Agent',
              });
              return;
            }

            let parsedJson = null;
            if (bodyText.trim()) {
              try {
                parsedJson = JSON.parse(bodyText);
              } catch (_) {
                parsedJson = null;
              }
            }

            if (statusCode === 401 || statusCode === 403) {
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'AUTH_FAILED',
                message: extractApiErrorMessage(parsedJson, statusCode),
              });
              return;
            }

            if (statusCode === 429) {
              const retryAfter = resHeaders['retry-after'] ? `（请 ${resHeaders['retry-after']} 秒后重试）` : '';
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'RATE_LIMITED',
                message: `请求过于频繁被限流${retryAfter}`,
              });
              return;
            }

            if (statusCode < 200 || statusCode >= 300) {
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'HTTP_ERROR',
                message: extractApiErrorMessage(parsedJson, statusCode),
              });
              return;
            }

            if (!parsedJson || typeof parsedJson !== 'object') {
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'HTTP_ERROR',
                message: '服务端返回了非 JSON 响应',
              });
              return;
            }

            if (parsedJson.ok === false) {
              const apiCode = String(parsedJson?.error?.code || '');
              const errorCode =
                apiCode === 'unauthorized' || apiCode === 'invalid_api_token' || apiCode === 'insufficient_scope'
                  ? 'AUTH_FAILED'
                  : 'HTTP_ERROR';
              finish({
                ok: false,
                status: statusCode,
                errorCode,
                message: extractApiErrorMessage(parsedJson, statusCode),
              });
              return;
            }

            finish({
              ok: true,
              status: statusCode,
              notModified: false,
              etag: typeof resHeaders.etag === 'string' ? resHeaders.etag : '',
              body: parsedJson,
            });
          });
        }
      );

      const effectiveTimeout = clampInteger(timeoutMs, minTimeoutMs, 30000, DEFAULT_CONFIG.requestTimeoutMs);
      req.setTimeout(effectiveTimeout, () => {
        req.destroy();
        finish({
          ok: false,
          status: 0,
          errorCode: 'TIMEOUT',
          message: `请求超时（>${effectiveTimeout}ms），请检查面板地址或网络连通性`,
        });
      });

      req.on('error', (err) => {
        if (settled) return;
        finish({
          ok: false,
          status: 0,
          errorCode: 'NETWORK_ERROR',
          message: `网络连接失败：${err?.code || err?.message || String(err)}`,
        });
      });

      req.end();
    });
  }

  function extractServersPayload(responseBody) {
    const data = responseBody && typeof responseBody.data === 'object' && responseBody.data !== null
      ? responseBody.data
      : responseBody;

    if (Array.isArray(data)) {
      return {
        servers: data,
        total: data.length,
        compact: false,
        inlineDdnsData: null,
      };
    }

    const servers = Array.isArray(data?.servers) ? data.servers : [];
    const total = typeof data?.total === 'number' ? data.total : servers.length;
    const compact = Boolean(data?.compact);
    const inlineDdnsData = data && data.ddns !== undefined ? data.ddns : null;

    return {
      servers,
      total,
      compact,
      inlineDdnsData,
    };
  }

  function extractDdnsItems(ddnsPayload) {
    if (!ddnsPayload) {
      return { items: [], globalEnabled: null };
    }
    const data = ddnsPayload.data && typeof ddnsPayload.data === 'object'
      ? ddnsPayload.data
      : ddnsPayload;
    if (Array.isArray(data)) {
      return { items: data, globalEnabled: null };
    }
    return {
      items: Array.isArray(data.items) ? data.items : [],
      globalEnabled: typeof data.global_enabled === 'boolean' ? data.global_enabled : null,
    };
  }

  function hasEmbeddedServerDdns(servers) {
    return servers.some((item) => item && typeof item.ddns === 'object' && item.ddns !== null);
  }

  function createRuntime(deps = {}) {
    // 宿主可能在 preload 执行后才注入 utools。
    function host() {
      if (deps.utoolsApi !== undefined) return deps.utoolsApi;
      return typeof window !== 'undefined' ? window.utools : undefined;
    }
    const platformName = deps.platform || process.platform;
    const execFileFn = deps.execFile || childProcess.execFile;
    const minTimeoutMs = typeof deps.minTimeoutMs === 'number' && deps.minTimeoutMs > 0 ? deps.minTimeoutMs : 2000;
    const overrideTimeoutMs = typeof deps.timeoutMs === 'number' && deps.timeoutMs > 0 ? deps.timeoutMs : undefined;

    function getDataDir() {
      return resolveLocalDataDir(host(), deps.localDataDir);
    }

    function getConfigPath() {
      return path.join(getDataDir(), CONFIG_FILE_NAME);
    }

    function getSnapshotPath() {
      return path.join(getDataDir(), SNAPSHOT_FILE_NAME);
    }

    function getPlatform() {
      return {
        isMacOS: Boolean(callHost(host(), 'isMacOS', platformName === 'darwin')),
        isWindows: Boolean(callHost(host(), 'isWindows', platformName === 'win32')),
        isLinux: Boolean(callHost(host(), 'isLinux', platformName === 'linux')),
        isDarkColors: Boolean(callHost(host(), 'isDarkColors', false)),
        isDev: Boolean(callHost(host(), 'isDev', false)),
        localDataPath: getDataDir(),
      };
    }

    function loadConfig() {
      const stored = readJsonSafe(getConfigPath());
      return normalizeConfigRecord(stored);
    }

    function saveConfig(partial) {
      if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
        return {
          ok: false,
          errorCode: 'INVALID_CONFIG',
          message: '配置参数必须是对象',
        };
      }

      const current = loadConfig();
      let nextBaseUrl = current.baseUrl;
      if (Object.prototype.hasOwnProperty.call(partial, 'baseUrl')) {
        const checked = validateBaseUrl(partial.baseUrl);
        if (!checked.ok) {
          return {
            ok: false,
            errorCode: checked.errorCode,
            message: checked.message,
          };
        }
        nextBaseUrl = checked.value;
      }

      const merged = normalizeConfigRecord({
        ...current,
        ...partial,
        baseUrl: nextBaseUrl,
      });

      try {
        writeJsonAtomic(getConfigPath(), merged, 0o600);
        return {
          ok: true,
          config: merged,
        };
      } catch (err) {
        return {
          ok: false,
          errorCode: 'STORAGE_ERROR',
          message: `保存配置失败：${err?.message || String(err)}`,
        };
      }
    }

    function clearCache() {
      generation++;
      inFlight = undefined;
      const snapshotPath = getSnapshotPath();
      try {
        if (fs.existsSync(snapshotPath)) {
          fs.unlinkSync(snapshotPath);
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          errorCode: 'STORAGE_ERROR',
          message: `清除缓存失败：${err?.message || String(err)}`,
        };
      }
    }

    function loadSnapshot() {
      const stored = readJsonSafe(getSnapshotPath());
      if (!stored || !Array.isArray(stored.rawServers)) {
        return null;
      }
      return stored;
    }

    let backgroundListener;
    let inFlight;
    let generation = 0;
    function fetchSnapshot(options = {}) {
      if (inFlight && !options.force) return inFlight;
      const version = ++generation;
      const request = requestSnapshot(options, version).finally(() => {
        if (request === inFlight) inFlight = undefined;
      });
      inFlight = request;
      return request;
    }

    function saveSearchCache(entries, source) {
      const snapshot = loadSnapshot();
      if (!snapshot || snapshot.searchIndex || snapshot.fetchedAt !== source.fetchedAt ||
          snapshot.sourceBaseUrl !== source.sourceBaseUrl || !Array.isArray(entries)) return;
      try {
        writeJsonAtomic(getSnapshotPath(), { ...snapshot, searchIndex: entries }, 0o600);
      } catch (_) {
        // 索引写入失败仍可从原始快照检索。
      }
    }

    let scheduled = false;
    function scheduleRefresh() {
      if (scheduled || inFlight) return;
      scheduled = true;
      const version = generation;
      Promise.resolve().then(async () => {
        scheduled = false;
        if (inFlight || version !== generation) return;
        const result = await fetchSnapshot({ force: false });
        if (generation === version + 1 && result.ok && result.snapshot) backgroundListener?.(result.snapshot);
      }).catch(() => {
        // 主框始终使用上次成功的快照，网络错误由前台刷新显示。
      });
    }

    // 仅主框复用解析结果，文件被其他窗口原子替换后立即重读。
    const files = new Map();
    function readForPush(file) {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) return null;
      const previous = files.get(file);
      const stamp = [stat.ino, stat.mtimeMs, stat.size].join('/');
      if (previous?.stamp === stamp) return previous.data;
      const data = readJsonSafe(file);
      files.set(file, { stamp, data });
      return data;
    }

    // 兼容升级前的快照、以及前端尚未生成拼音的首次请求。
    function fromRaw(s) {
      const meta = s.asset_meta || {};
      const percent = (used, total) => total > 0 ? used * 100 / total : null;
      return {
        ...s, ...meta, id: String(s.id), regionAlias: s.region === 'JP' ? 'JP 日本 东京 大阪' : s.region, group: s.server_group ?? s.group,
        isHidden: [true, 1, '1', 'true'].includes(s.is_hidden ?? s.isHidden),
        isOnline: s.is_online ?? s.isOnline ?? (s.status === 'online'),
        ip: s.ip_v4_address || s.ipv4 || s.ip_v6_address || s.ipv6,
        ddns: s.ddns?.domains || s.ddns?.domain, sshAlias: meta.ssh_alias,
        ramPercent: s.ram_percent ?? percent(s.ram_used, s.ram_total),
        trafficPercent: s.traffic_used_percent, daysUntilExpire: s.days_until_expire,
        netIn: s.net_in_speed, netOut: s.net_out_speed,
        latency: ['ct', 'cu', 'cm'].map((k, i) =>
          ['电信', '联通', '移动'][i] + ' ' + (s['ping_' + k] ?? '--') + 'ms').join(' / '),
      };
    }

    function pushRow(s) {
      const pct = value => value == null ? '--' : Math.round(value) + '%';
      const days = s.daysUntilExpire;
      const speed = value => value == null ? '--' : Math.round(value / 1024) + ' KB/s';
      const parts = [
        s.isOnline ? `CPU ${pct(s.cpu)} · RAM ${pct(s.ramPercent)}` : '离线',
        '流量 ' + (s.trafficPercent == null ? s.trafficUsage || '--' : pct(s.trafficPercent)),
        s.ip || s.ddns || s.sshAlias,
        days == null ? '' : days < 0 ? '已过期' : days + '天到期',
      ].filter(Boolean);
      const title = [
        s.group, s.region, `↑ ${speed(s.netOut)} ↓ ${speed(s.netIn)}`,
        s.ddns && 'DDNS ' + s.ddns, s.latency, '回车打开卡片详情',
      ].filter(Boolean).join(' · ');
      return {
        icon: 'logo.png', _cfsmServerId: s.id, title,
        text: `${s.isOnline ? '🟢' : '🔴'} ${s.name || s.id} ｜ ${parts.join(' · ')}`,
      };
    }

    let lastQuery = '';
    let results = [];
    function matchesTerm(s, text, term) {
      switch (term) {
        case '@online': case '@on': case 'status:online': return s.isOnline;
        case '@offline': case '@off': case 'status:offline': return !s.isOnline;
        case '@expiring': case '@exp': case 'status:expiring':
          return s.daysUntilExpire != null && s.daysUntilExpire <= 30;
        case '@high': case '@traffic': case 'status:high-traffic': return s.highTraffic || s.trafficPercent >= 85;
        case '@drifted': case '@ddns': case 'status:drifted': return s.drifted;
      }
      const filter = /^(g|group|r|region|t|tag|p|provider):(.+)$/.exec(term);
      if (!filter) return text.includes(term);
      const field = { g: s.group, r: s.regionAlias || s.region, t: s.tags, p: s.provider }[filter[1][0]];
      return String(field || '').toLowerCase().includes(filter[2]);
    }

    function searchMain(query) {
      const dir = getDataDir();
      const config = normalizeConfigRecord(readForPush(path.join(dir, CONFIG_FILE_NAME)));
      if (!config.baseUrl || !config.apiToken) {
        return [{ icon: 'logo.png', text: '未配置 CFSM · 回车进入首次配置引导',
          title: '填写面板地址与只读 API Token 后即可秒搜 VPS', _cfsmAction: 'open-settings' }];
      }
      const snapshot = readForPush(path.join(dir, SNAPSHOT_FILE_NAME));
      if (snapshot?.sourceBaseUrl !== config.baseUrl || !Array.isArray(snapshot.rawServers)) {
        scheduleRefresh();
        return [{ icon: 'logo.png', text: '首次加载 CFSM 节点数据 · 回车打开',
          title: '正在后台拉取节点列表', _cfsmAction: 'open-search' }];
      }
      if (Date.now() - (snapshot.fetchedAt || 0) >= config.refreshCooldownSec * 1000) scheduleRefresh();
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const rows = [];
      const indexed = Array.isArray(snapshot.searchIndex);
      for (const item of indexed ? snapshot.searchIndex : snapshot.rawServers) {
        if (item?.id == null) continue;
        const s = indexed ? item : fromRaw(item);
        if (s.isHidden && !config.showHiddenServers) continue;
        const text = [s.id, s.name, s.group, s.region, s.regionAlias, s.tags, s.ip, s.ddns, s.provider,
          s.purpose, s.note, s.sshAlias, s.network, s.pinyinFull, s.pinyinInitials].join(' ').toLowerCase();
        if (!terms.every(term => matchesTerm(s, text, term))) continue;
        rows.push(pushRow(s));
        if (rows.length === 6) break;
      }
      return rows;
    }

    function mainPush(action) {
      try {
        lastQuery = String(action?.payload || '').trim().replace(/^(?:vps|sm|cfsm|服务器监控)(?:\s+|$)/i, '');
        results = searchMain(lastQuery);
      } catch (_) {
        results = [{ icon: 'logo.png', text: '本地快照读取失败 · 回车检查设置', _cfsmAction: 'open-settings' }];
      }
      return results;
    }

    function selectMain(action) {
      const option = action?.option;
      const match = results.find(row => row.text === option?.text);
      const serverId = option?._cfsmServerId ?? match?._cfsmServerId;
      window.__cfsmPendingMainPushSelection = {
        serverId, action: serverId ? 'select-server' : option?._cfsmAction ?? match?._cfsmAction,
        query: lastQuery, ts: Date.now(),
      };
      return true;
    }

    function consumePendingSelection() {
      if (typeof window === 'undefined') return null;
      const pending = window.__cfsmPendingMainPushSelection;
      delete window.__cfsmPendingMainPushSelection;
      return pending || null;
    }

    async function requestSnapshot(options, version) {
      const startedAt = Date.now();
      const force = Boolean(options && options.force);
      const includeDdnsOpt = options && typeof options.includeDdns === 'boolean'
        ? options.includeDdns
        : undefined;

      const config = loadConfig();
      if (!config.baseUrl || !config.apiToken) {
        return {
          ok: false,
          notModified: false,
          snapshot: loadSnapshot(),
          latencyMs: Date.now() - startedAt,
          errorCode: 'CONFIG_MISSING',
          message: '请先在设置页配置 CF-Server-Monitor 面板地址与只读 API Token',
          warnings: [],
        };
      }

      const urlCheck = validateBaseUrl(config.baseUrl);
      if (!urlCheck.ok || !urlCheck.value) {
        return {
          ok: false,
          notModified: false,
          snapshot: loadSnapshot(),
          latencyMs: Date.now() - startedAt,
          errorCode: 'INVALID_URL',
          message: urlCheck.message || '面板地址格式无效',
          warnings: [],
        };
      }

      const baseUrl = urlCheck.value;
      const rawCached = loadSnapshot();
      const cached = rawCached && rawCached.sourceBaseUrl === baseUrl ? rawCached : null;

      const queryParams = new URLSearchParams({
        view: 'card',
        include_ddns: 'true',
      });
      if (force) {
        queryParams.set('refresh', 'true');
      }

      const serversUrl = `${baseUrl}/api/v1/servers?${queryParams.toString()}`;
      const serversRes = await performHttpJsonRequest({
        url: serversUrl,
        token: config.apiToken,
        userAgent: config.customUserAgent,
        etag: !force && cached && cached.etag ? cached.etag : '',
        timeoutMs: overrideTimeoutMs ?? config.requestTimeoutMs,
        minTimeoutMs,
      });

      if (!serversRes.ok) {
        return {
          ok: false,
          notModified: false,
          snapshot: cached,
          latencyMs: Date.now() - startedAt,
          errorCode: serversRes.errorCode,
          httpStatus: serversRes.status || undefined,
          message: serversRes.message,
          warnings: [],
        };
      }

      const now = Date.now();

      if (serversRes.notModified && cached) {
        const updatedSnapshot = {
          ...cached,
          fetchedAt: now,
          etag: serversRes.etag || cached.etag || '',
        };
        try {
          if (version === generation) writeJsonAtomic(getSnapshotPath(), updatedSnapshot, 0o600);
        } catch (_) {
          // 缓存写入失败不阻断本次结果返回
        }
        return {
          ok: true,
          notModified: true,
          snapshot: updatedSnapshot,
          latencyMs: Date.now() - startedAt,
          warnings: [],
        };
      }

      const parsedServers = extractServersPayload(serversRes.body);
      const warnings = [];

      let ddnsItems = Array.isArray(cached?.ddnsItems) ? cached.ddnsItems : [];
      let ddnsFetchedAt = Number(cached?.ddnsFetchedAt) || 0;
      let ddnsGlobalEnabled = typeof cached?.ddnsGlobalEnabled === 'boolean'
        ? cached.ddnsGlobalEnabled
        : null;

      const inlinePresent = Boolean(parsedServers.inlineDdnsData) || hasEmbeddedServerDdns(parsedServers.servers);

      if (parsedServers.inlineDdnsData) {
        const extracted = extractDdnsItems(parsedServers.inlineDdnsData);
        ddnsItems = extracted.items;
        ddnsGlobalEnabled = extracted.globalEnabled;
        ddnsFetchedAt = now;
      } else if (inlinePresent) {
        ddnsFetchedAt = now;
      } else if (includeDdnsOpt !== false) {
        const ddnsIntervalMs = config.ddnsRefreshIntervalSec * 1000;
        const ddnsStale = !ddnsFetchedAt || (now - ddnsFetchedAt) >= ddnsIntervalMs;
        const shouldFetchDdns = includeDdnsOpt === true || force || ddnsStale;

        if (shouldFetchDdns) {
          const ddnsRes = await performHttpJsonRequest({
            url: `${baseUrl}/api/v1/ddns`,
            token: config.apiToken,
            userAgent: config.customUserAgent,
            etag: '',
            timeoutMs: overrideTimeoutMs ?? config.requestTimeoutMs,
            minTimeoutMs,
          });
          if (ddnsRes.ok && ddnsRes.body) {
            const extracted = extractDdnsItems(ddnsRes.body);
            ddnsItems = extracted.items;
            ddnsGlobalEnabled = extracted.globalEnabled;
            ddnsFetchedAt = now;
          } else {
            warnings.push(`DDNS 状态刷新失败，已保留本地缓存：${ddnsRes.message || '未知错误'}`);
          }
        }
      }

      const snapshot = {
        schemaVersion: 1,
        sourceBaseUrl: baseUrl,
        fetchedAt: now,
        ddnsFetchedAt,
        etag: serversRes.etag || '',
        ddnsGlobalEnabled,
        rawServers: parsedServers.servers,
        ddnsItems,
        meta: {
          total: parsedServers.total,
          compact: parsedServers.compact,
          inlineDdns: inlinePresent,
        },
      };

      try {
        if (version === generation) writeJsonAtomic(getSnapshotPath(), snapshot, 0o600);
      } catch (err) {
        warnings.push(`本地快照写入失败：${err?.message || String(err)}`);
      }

      return {
        ok: true,
        notModified: false,
        snapshot,
        latencyMs: Date.now() - startedAt,
        warnings,
      };
    }

    async function testConnection(candidate) {
      const startedAt = Date.now();
      if (!candidate || typeof candidate !== 'object') {
        return {
          ok: false,
          latencyMs: 0,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'CONFIG_MISSING',
          message: '请填写面板地址与 API Token',
        };
      }

      const rawUrl = stripControlChars(candidate.baseUrl ?? '', 512);
      const token = stripControlChars(candidate.apiToken ?? '', 512);
      if (!rawUrl || !token) {
        return {
          ok: false,
          latencyMs: 0,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'CONFIG_MISSING',
          message: '面板地址与 API Token 均为必填项',
        };
      }

      const urlCheck = validateBaseUrl(rawUrl);
      if (!urlCheck.ok || !urlCheck.value) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'INVALID_URL',
          message: urlCheck.message || '面板地址格式无效',
        };
      }

      const customUa = stripControlChars(candidate.customUserAgent ?? '', 160) || DEFAULT_USER_AGENT;
      const timeoutMs = clampInteger(
        overrideTimeoutMs ?? candidate.requestTimeoutMs,
        minTimeoutMs,
        30000,
        DEFAULT_CONFIG.requestTimeoutMs
      );
      const res = await performHttpJsonRequest({
        url: `${urlCheck.value}/api/v1/servers?compact=true`,
        token,
        userAgent: customUa,
        etag: '',
        timeoutMs,
        minTimeoutMs,
      });

      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        return {
          ok: false,
          latencyMs,
          serverCount: 0,
          onlineCount: 0,
          errorCode: res.errorCode,
          httpStatus: res.status || undefined,
          message: res.message,
        };
      }

      const parsed = extractServersPayload(res.body);
      const serverCount = parsed.servers.length;
      const onlineCount = parsed.servers.filter((item) => Boolean(item && item.is_online)).length;

      return {
        ok: true,
        latencyMs,
        serverCount,
        onlineCount,
        errorCode: null,
        message: `连接成功，共发现 ${serverCount} 台服务器（在线 ${onlineCount} 台）`,
      };
    }

    function copyText(text) {
      const content = String(text ?? '');
      return callHost(host(), 'copyText', false, content) !== false;
    }

    function openExternal(url) {
      const checked = validateExternalUrl(url);
      if (!checked.ok) {
        return {
          ok: false,
          errorCode: checked.errorCode,
          message: checked.message,
        };
      }
      if (callHost(host(), 'shellOpenExternal', false, checked.value) !== false) {
        return {
          ok: true,
          url: checked.value,
        };
      }
      return {
        ok: false,
        errorCode: 'UNAVAILABLE',
        message: '当前运行环境不支持调用外部浏览器',
      };
    }

    function openSshTerminal(target) {
      const checked = validateSshTarget(target);
      if (!checked.ok) {
        return Promise.resolve({
          ok: false,
          launched: false,
          copied: false,
          command: '',
          errorCode: checked.errorCode,
          message: checked.message,
        });
      }

      const command = buildSshCommand(checked.value);

      if (platformName === 'darwin') {
        const osaArgs = [
          '-e', 'on run argv',
          '-e', 'tell application "Terminal"',
          '-e', 'activate',
          '-e', 'do script (item 1 of argv)',
          '-e', 'end tell',
          '-e', 'end run',
          '--',
          command,
        ];

        return new Promise((resolve) => {
          execFileFn('osascript', osaArgs, { shell: false, timeout: 5000 }, (err) => {
            if (!err) {
              resolve({
                ok: true,
                launched: true,
                copied: false,
                command,
                message: '已在 macOS 终端中发起 SSH 连接',
              });
              return;
            }
            const copied = copyText(command);
            resolve({
              ok: true,
              launched: false,
              copied,
              command,
              message: copied
                ? '未能自动拉起终端，已复制 SSH 命令到剪贴板'
                : '未能自动拉起终端，请手动执行 SSH 命令',
            });
          });
        });
      }

      const copied = copyText(command);
      return Promise.resolve({
        ok: true,
        launched: false,
        copied,
        command,
        message: copied
          ? '已复制 SSH 命令到剪贴板，请在终端粘贴执行'
          : '当前平台不支持直接拉起终端，请手动执行 SSH 命令',
      });
    }

    const bridge = Object.freeze({
      consumePendingSelection,
      saveSearchCache,
      onBackgroundSnapshot(listener) {
        backgroundListener = listener;
        return () => { backgroundListener = undefined; };
      },
      getPlatform,
      loadConfig,
      saveConfig,
      clearCache,
      loadSnapshot,
      fetchSnapshot,
      testConnection,
      copyText,
      openExternal,
      openSshTerminal,
    });
    return { bridge, mainPush, selectMain };
  }

  if (typeof window !== 'undefined') {
    const runtime = createRuntime();
    window.cfsmBridge = runtime.bridge;
    if (window.utools && typeof window.utools.onMainPush === 'function') {
      window.utools.onMainPush(runtime.mainPush, runtime.selectMain);
    }
  }
  if (typeof window === 'undefined' && typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_CONFIG,
      DEFAULT_USER_AGENT,
      validateBaseUrl,
      validateExternalUrl,
      validateSshTarget,
      buildSshCommand,
      createBridge: deps => createRuntime(deps).bridge,
    };
  }
} catch (err) {
  if (typeof window === 'undefined') throw err;
  window.__cfsmPreloadError = String(err?.message || err).slice(0, 500);
}
