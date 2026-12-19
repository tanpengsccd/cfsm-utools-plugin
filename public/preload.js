'use strict';

/**
 * CF-Server-Monitor uTools 插件 Preload 安全桥接层
 *
 * 合规约束：
 * - 明文可读 CommonJS，不经打包、压缩或混淆
 * - 严格兼容 Node 16.17.1（uTools 7.8.0 / Electron 22.3.27），零第三方依赖
 * - 仅使用无 node: 前缀的 Node 16 内置模块与 window.utools
 * - 最小暴露原则：仅挂载冻结的 window.cfsmBridge、一次性主框选择及失败诊断
 * - 所有本地配置与快照均保存在插件本地数据目录（0600），不写入 uTools 云同步数据库
 * - 无后台定时轮询、无剪贴板监听、无远程代码执行、绝不记录代理凭据或 API Token
 */

// 将模块加载放在错误捕获范围内，同时隔离宿主全局变量。
try {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const http = require('http');
  const https = require('https');
  const net = require('net');
  const tls = require('tls');
  const zlib = require('zlib');
  const childProcess = require('child_process');
  const URL = require('url').URL;

  const DEFAULT_USER_AGENT = 'CFSM-uTools-Plugin/0.1.0';
  const CONFIG_FILE_NAME = 'config.json';
  const SNAPSHOT_FILE_NAME = 'snapshot.json';
  const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  const MAX_CONNECT_HEADER_BYTES = 16 * 1024;
  const MAX_REDIRECTS = 2;
  const SYSTEM_PROXY_CACHE_TTL_MS = 10000;
  const SYSTEM_PROXY_EXEC_TIMEOUT_MS = 1500;
  const MIN_TIMEOUT_SEC = 3;
  const MAX_TIMEOUT_SEC = 30;
  const DEFAULT_TIMEOUT_SEC = 8;

  const ALLOWED_DEFAULT_ACTIONS = new Set([
    'details',
    'copy-ip',
    'copy-ssh',
    'open-ssh',
    'open-panel',
    'copy-ddns',
  ]);

  const ALLOWED_IP_VERSIONS = new Set(['v4', 'v6']);
  const ALLOWED_PROXY_MODES = new Set(['system', 'direct', 'custom']);
  const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
  const ALLOWED_TOKEN_SCOPES = new Set(['read', 'full', 'unknown']);
  const ALLOWED_TOKEN_META_SOURCES = new Set(['header', 'me', 'mcp', 'fallback_403', 'unknown']);
  const ALLOWED_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  const ALLOWED_TARGET_OS = new Set(['linux', 'docker', 'windows', 'mac']);
  const ALLOWED_AGENT_MODES = new Set(['install', 'uninstall']);
  const ALLOWED_DDNS_RECORD_TYPES = new Set(['A', 'AAAA', 'both']);
  const WRITE_MCP_TOOL_NAMES = new Set([
    'cfsm_update_server',
    'cfsm_create_server',
    'cfsm_delete_server',
    'cfsm_reorder_servers',
  ]);
  const CLIPBOARD_EXEC_TIMEOUT_MS = 600;
  const MAX_CLIPBOARD_LENGTH = 4096;

  const DEFAULT_CONFIG = Object.freeze({
    baseUrl: '',
    apiToken: '',
    customUserAgent: DEFAULT_USER_AGENT,
    refreshCooldownSec: 30,
    ddnsRefreshIntervalSec: 600,
    requestTimeoutMs: DEFAULT_TIMEOUT_SEC * 1000,
    requestTimeoutSec: DEFAULT_TIMEOUT_SEC,
    proxyMode: 'system',
    proxyUrl: '',
    theme: 'system',
    autoHideAfterAction: false,
    defaultAction: 'copy-ip',
    showHiddenServers: false,
    preferredIpVersion: 'v4',
    compactCards: false,
    tokenScope: 'unknown',
    tokenMeta: null,
    dangerUndoDelaySec: 10,
  });

  const REGION_ALIASES = Object.freeze({
    JP: 'JP 日本 东京 大阪 tokyo osaka japan',
    HK: 'HK 香港 hongkong',
    SG: 'SG 新加坡 狮城 singapore',
    US: 'US 美国 洛杉矶 圣何塞 纽约 美西 美东 usa',
    UK: 'UK GB 英国 伦敦 欧洲 london',
    GB: 'GB UK 英国 伦敦 欧洲 london',
    DE: 'DE 德国 法兰克福 欧洲 germany frankfurt',
    FR: 'FR 法国 巴黎 欧洲 france paris',
    KR: 'KR 韩国 首尔 korea seoul',
    TW: 'TW 台湾 台北 taiwan taipei',
    NL: 'NL 荷兰 阿姆斯特丹 欧洲 netherlands amsterdam',
    TR: 'TR 土耳其 伊斯坦布尔 turkey istanbul',
    CA: 'CA 加拿大 多伦多 温哥华 canada',
    AU: 'AU 澳大利亚 澳洲 悉尼 australia sydney',
    RU: 'RU 俄罗斯 莫斯科 russia',
    IN: 'IN 印度 孟买 新德里 india',
    CN: 'CN 中国 大陆 china',
  });

  const SOCKS5_REPLY_LABELS = Object.freeze({
    0x01: '代理服务器内部错误',
    0x02: '代理规则禁止连接目标',
    0x03: '目标网络不可达',
    0x04: '目标主机不可达',
    0x05: '目标拒绝连接',
    0x06: '连接 TTL 已过期',
    0x07: '代理不支持该命令',
    0x08: '代理不支持该地址类型',
  });

  const SAFE_IDENTIFIER_RE = /^(?!-)[A-Za-z0-9._-]{1,64}$/;
  const SAFE_HOSTNAME_RE = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
  const SAFE_IPV6_RE = /^[0-9A-Fa-f:]{2,45}$/;
  const SHELL_META_RE = /[\s;|&$`()<>\\!\n\r\t'"`{}[\]*?~#]/;
  const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function stripControlChars(value, maxLen) {
    return String(value ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, maxLen);
  }

  function scrubCredentialText(text) {
    return String(text ?? '').replace(/:\/\/[^@\s/]+@/g, '://***@');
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

  function stripIpv6Brackets(host) {
    const text = String(host || '');
    if (text.startsWith('[') && text.endsWith(']')) {
      return text.slice(1, -1);
    }
    return text;
  }

  function formatHostPort(host, port) {
    const cleanHost = stripIpv6Brackets(host);
    const wrapped = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
    return `${wrapped}:${port}`;
  }

  function safeDecodeUriComponent(value) {
    if (!value) return '';
    try {
      return decodeURIComponent(value);
    } catch (_) {
      return value;
    }
  }

  function formatTimeoutSec(timeoutMs) {
    const sec = timeoutMs / 1000;
    const text = Number.isInteger(sec)
      ? String(sec)
      : sec.toFixed(2).replace(/\.?0+$/, '');
    return `${text}s`;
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

  function toRealIp(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const lower = raw.toLowerCase();
    if (lower === '0' || lower === '1' || lower === 'false' || lower === 'true' || lower === 'null' || lower === 'undefined') {
      return '';
    }
    return raw;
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

  function formatSanitizedProxyUrl(parsedProxy) {
    if (!parsedProxy) return '';
    return `${parsedProxy.protocol}//${formatHostPort(parsedProxy.hostname, parsedProxy.port)}`;
  }

  function validateProxyUrl(rawValue) {
    const rawText = String(rawValue ?? '');
    if (CONTROL_CHARS_RE.test(rawText)) {
      return { ok: false, errorCode: 'INVALID_PROXY', message: '代理地址包含非法控制字符' };
    }
    const trimmed = rawText.trim();
    if (!trimmed) {
      return { ok: true, value: '', parsed: null };
    }
    if (trimmed.length > 512) {
      return { ok: false, errorCode: 'INVALID_PROXY', message: '代理地址长度不能超过 512 个字符' };
    }
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      return {
        ok: false,
        errorCode: 'INVALID_PROXY',
        message: '代理地址格式无效，请使用 http://、https://、socks5:// 或 socks5h://',
      };
    }
    if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
      return {
        ok: false,
        errorCode: 'INVALID_PROXY',
        message: '代理地址仅支持 http://、https://、socks5:// 或 socks5h:// 协议',
      };
    }
    const hostname = stripIpv6Brackets(parsed.hostname);
    if (!hostname) {
      return { ok: false, errorCode: 'INVALID_PROXY', message: '代理地址缺少主机名' };
    }
    if (parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/')) {
      return { ok: false, errorCode: 'INVALID_PROXY', message: '代理地址不得包含路径、查询参数或锚点片段' };
    }
    const defaultPort = parsed.protocol === 'https:' ? 443 : parsed.protocol === 'http:' ? 80 : 1080;
    let port = defaultPort;
    if (parsed.port !== '') {
      const parsedPort = Number(parsed.port);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        return { ok: false, errorCode: 'INVALID_PROXY', message: '代理端口必须是 1..65535 的整数' };
      }
      port = parsedPort;
    }
    const info = {
      protocol: parsed.protocol,
      hostname,
      port,
      username: safeDecodeUriComponent(parsed.username),
      password: safeDecodeUriComponent(parsed.password),
      sanitizedUrl: '',
    };
    info.sanitizedUrl = formatSanitizedProxyUrl(info);
    return { ok: true, value: trimmed, parsed: info };
  }

  function normalizeProxyCandidateUrl(rawValue, defaultScheme) {
    const trimmed = stripControlChars(rawValue, 512);
    if (!trimmed) return '';
    const withScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `${defaultScheme || 'http'}://${trimmed}`;
    const checked = validateProxyUrl(withScheme);
    return checked.ok && checked.parsed ? checked.value : '';
  }

  function parsePortNumber(rawPort) {
    const num = Number(String(rawPort ?? '').trim());
    if (!Number.isInteger(num) || num < 1 || num > 65535) return 0;
    return num;
  }

  function parseMacScutilProxy(stdout) {
    const text = String(stdout ?? '');
    const lines = text.split(/\r?\n/);
    const map = Object.create(null);
    const exceptions = [];
    let inExceptions = false;

    for (const line of lines) {
      if (inExceptions) {
        if (/^\s*\}/.test(line)) {
          inExceptions = false;
          continue;
        }
        const entryMatch = /^\s*\d+\s*:\s*(.+?)\s*$/.exec(line);
        if (entryMatch && entryMatch[1]) {
          exceptions.push(entryMatch[1].trim());
        }
        continue;
      }
      if (/^\s*ExceptionsList\s*:\s*<array>\s*\{/.test(line)) {
        inExceptions = true;
        continue;
      }
      const kvMatch = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/.exec(line);
      if (kvMatch) {
        map[kvMatch[1]] = kvMatch[2].trim();
      }
    }

    const buildHostPortUrl = (enabledFlag, hostVal, portVal, scheme) => {
      if (enabledFlag !== '1') return '';
      const host = stripControlChars(hostVal || '', 253);
      const port = parsePortNumber(portVal);
      if (!host || !port) return '';
      if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(host)) {
        return normalizeProxyCandidateUrl(host, scheme);
      }
      return normalizeProxyCandidateUrl(`${scheme}://${formatHostPort(host, port)}`, scheme);
    };

    const httpProxy = buildHostPortUrl(map.HTTPEnable, map.HTTPProxy, map.HTTPPort, 'http');
    // macOS scutil 中的 HTTPSProxy 指向处理 HTTPS CONNECT 隧道的代理端口（通常为明文 HTTP 代理）
    const httpsProxy = buildHostPortUrl(map.HTTPSEnable, map.HTTPSProxy, map.HTTPSPort, 'http');
    const socksProxy = buildHostPortUrl(map.SOCKSEnable, map.SOCKSProxy, map.SOCKSPort, 'socks5');

    return {
      source: (httpProxy || httpsProxy || socksProxy) ? 'macos-scutil' : 'none',
      httpProxy,
      httpsProxy,
      allProxy: '',
      socksProxy,
      exceptions,
      excludeSimpleHostnames: map.ExcludeSimpleHostnames === '1',
    };
  }

  function parseWindowsRegProxy(stdout) {
    const text = String(stdout ?? '');
    const lines = text.split(/\r?\n/);
    const map = Object.create(null);

    for (const line of lines) {
      const match = /^\s*([A-Za-z0-9_]+)\s+REG_[A-Z0-9_]+\s+(.*)$/.exec(line);
      if (match) {
        map[match[1]] = match[2].trim();
      }
    }

    const enableRaw = String(map.ProxyEnable || '').trim();
    const enabled = enableRaw === '1' || /^0x0*1$/i.test(enableRaw);
    const serverRaw = String(map.ProxyServer || '').trim();
    const overrideRaw = String(map.ProxyOverride || '').trim();

    let httpProxy = '';
    let httpsProxy = '';
    let socksProxy = '';
    const exceptions = [];
    let excludeSimpleHostnames = false;

    if (overrideRaw) {
      for (const token of overrideRaw.split(/[;,]+/)) {
        const clean = token.trim();
        if (!clean) continue;
        if (clean.toLowerCase() === '<local>') {
          excludeSimpleHostnames = true;
        } else {
          exceptions.push(clean);
        }
      }
    }

    if (enabled && serverRaw) {
      if (serverRaw.includes('=')) {
        for (const part of serverRaw.split(';')) {
          const eqIdx = part.indexOf('=');
          if (eqIdx <= 0) continue;
          const proto = part.slice(0, eqIdx).trim().toLowerCase();
          const addr = part.slice(eqIdx + 1).trim();
          if (!addr) continue;
          if (proto === 'http') {
            httpProxy = normalizeProxyCandidateUrl(addr, 'http');
          } else if (proto === 'https') {
            httpsProxy = normalizeProxyCandidateUrl(addr, 'http');
          } else if (proto === 'socks' || proto === 'socks5' || proto === 'socks5h') {
            socksProxy = normalizeProxyCandidateUrl(addr, 'socks5');
          }
        }
      } else {
        const normalized = normalizeProxyCandidateUrl(serverRaw, 'http');
        if (normalized.startsWith('socks5://') || normalized.startsWith('socks5h://')) {
          socksProxy = normalized;
        } else if (normalized) {
          httpProxy = normalized;
          httpsProxy = normalized;
        }
      }
    }

    return {
      source: (httpProxy || httpsProxy || socksProxy) ? 'windows-reg' : 'none',
      httpProxy,
      httpsProxy,
      allProxy: '',
      socksProxy,
      exceptions,
      excludeSimpleHostnames,
    };
  }

  function parseEnvProxy(env) {
    const src = env && typeof env === 'object' ? env : {};
    const httpsProxy = normalizeProxyCandidateUrl(src.HTTPS_PROXY || src.https_proxy || '', 'http');
    const httpProxy = normalizeProxyCandidateUrl(src.HTTP_PROXY || src.http_proxy || '', 'http');
    const allProxy = normalizeProxyCandidateUrl(src.ALL_PROXY || src.all_proxy || '', 'http');
    const noProxyRaw = String(src.NO_PROXY || src.no_proxy || '');
    const exceptions = noProxyRaw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return {
      source: (httpsProxy || httpProxy || allProxy) ? 'env' : 'none',
      httpProxy,
      httpsProxy,
      allProxy,
      socksProxy: '',
      exceptions,
      excludeSimpleHostnames: false,
    };
  }

  function ipv4ToUint32(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4) return null;
    let value = 0;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const num = Number(part);
      if (num < 0 || num > 255) return null;
      value = ((value << 8) | num) >>> 0;
    }
    return value;
  }

  function matchIpv4Cidr(ip, cidrRule) {
    const slashIdx = cidrRule.indexOf('/');
    if (slashIdx <= 0) return false;
    const netPart = cidrRule.slice(0, slashIdx).trim();
    const bitsStr = cidrRule.slice(slashIdx + 1).trim();
    if (!/^\d{1,2}$/.test(bitsStr)) return false;
    const prefixLen = Number(bitsStr);
    if (prefixLen < 0 || prefixLen > 32) return false;

    const ipInt = ipv4ToUint32(ip);
    if (ipInt === null) return false;

    // 兼容 macOS scutil 简写网段（如 169.254/16、10/8）
    const octets = netPart.split('.');
    if (octets.length < 1 || octets.length > 4) return false;
    while (octets.length < 4) octets.push('0');
    const netInt = ipv4ToUint32(octets.join('.'));
    if (netInt === null) return false;

    if (prefixLen === 0) return true;
    const mask = (0xffffffff << (32 - prefixLen)) >>> 0;
    return ((ipInt & mask) >>> 0) === ((netInt & mask) >>> 0);
  }

  function expandIpv6Words(ip) {
    const clean = stripIpv6Brackets(String(ip || '')).toLowerCase();
    const zoneIdx = clean.indexOf('%');
    const bare = zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean;
    if (!bare.includes(':')) return null;

    const pieces = bare.split('::');
    if (pieces.length > 2) return null;

    const parseSide = (side) => {
      if (!side) return [];
      const groups = side.split(':');
      const words = [];
      for (const group of groups) {
        if (group.includes('.')) {
          const v4 = ipv4ToUint32(group);
          if (v4 === null) return null;
          words.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
        } else if (/^[0-9a-f]{1,4}$/.test(group)) {
          words.push(parseInt(group, 16));
        } else {
          return null;
        }
      }
      return words;
    };

    const left = parseSide(pieces[0]);
    if (!left) return null;
    if (pieces.length === 1) {
      return left.length === 8 ? left : null;
    }
    const right = parseSide(pieces[1]);
    if (!right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return left.concat(new Array(missing).fill(0), right);
  }

  function matchIpv6Cidr(ip, cidrRule) {
    const slashIdx = cidrRule.indexOf('/');
    if (slashIdx <= 0) return false;
    const netPart = cidrRule.slice(0, slashIdx).trim();
    const bitsStr = cidrRule.slice(slashIdx + 1).trim();
    if (!/^\d{1,3}$/.test(bitsStr)) return false;
    const prefixLen = Number(bitsStr);
    if (prefixLen < 0 || prefixLen > 128) return false;

    const ipWords = expandIpv6Words(ip);
    const netWords = expandIpv6Words(netPart);
    if (!ipWords || !netWords) return false;

    let remaining = prefixLen;
    for (let i = 0; i < 8 && remaining > 0; i++) {
      if (remaining >= 16) {
        if (ipWords[i] !== netWords[i]) return false;
        remaining -= 16;
      } else {
        const mask = (0xffff << (16 - remaining)) & 0xffff;
        if ((ipWords[i] & mask) !== (netWords[i] & mask)) return false;
        remaining = 0;
      }
    }
    return true;
  }

  function parseTargetHostAndPort(targetUrlOrHost) {
    if (targetUrlOrHost && typeof targetUrlOrHost === 'object' && typeof targetUrlOrHost.hostname === 'string') {
      const defaultPort = targetUrlOrHost.protocol === 'https:' ? 443 : targetUrlOrHost.protocol === 'http:' ? 80 : 0;
      const port = targetUrlOrHost.port ? Number(targetUrlOrHost.port) : defaultPort;
      return {
        hostname: stripIpv6Brackets(targetUrlOrHost.hostname).toLowerCase(),
        port: Number.isInteger(port) ? port : 0,
      };
    }

    const raw = String(targetUrlOrHost || '').trim();
    if (!raw) return { hostname: '', port: 0 };

    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)) {
      try {
        const parsed = new URL(raw);
        return parseTargetHostAndPort(parsed);
      } catch (_) {
        return { hostname: '', port: 0 };
      }
    }

    const bracketMatch = /^\[([^\]]+)\](?::(\d+))?$/.exec(raw);
    if (bracketMatch) {
      return {
        hostname: bracketMatch[1].toLowerCase(),
        port: bracketMatch[2] ? Number(bracketMatch[2]) : 0,
      };
    }

    const colonCount = (raw.match(/:/g) || []).length;
    if (colonCount === 1) {
      const idx = raw.indexOf(':');
      const maybePort = Number(raw.slice(idx + 1));
      if (Number.isInteger(maybePort) && maybePort >= 1 && maybePort <= 65535) {
        return { hostname: raw.slice(0, idx).toLowerCase(), port: maybePort };
      }
    }

    return { hostname: stripIpv6Brackets(raw).toLowerCase(), port: 0 };
  }

  function escapeRegexLiteral(text) {
    return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }

  function shouldBypassProxy(targetUrlOrHost, options) {
    const target = parseTargetHostAndPort(targetUrlOrHost);
    const hostname = target.hostname;
    if (!hostname) return false;

    const opts = Array.isArray(options)
      ? { exceptions: options, excludeSimpleHostnames: false }
      : (options && typeof options === 'object' ? options : {});
    const exceptions = Array.isArray(opts.exceptions) ? opts.exceptions : [];
    const excludeSimpleHostnames = Boolean(opts.excludeSimpleHostnames);
    const targetIpVersion = net.isIP(hostname);
    const isSimpleHost = targetIpVersion === 0 && !hostname.includes('.');

    if (excludeSimpleHostnames && isSimpleHost) {
      return true;
    }

    for (const rawRule of exceptions) {
      const rule = String(rawRule || '').trim().toLowerCase();
      if (!rule) continue;
      if (rule === '*') return true;
      if (rule === '<local>') {
        if (isSimpleHost) return true;
        continue;
      }

      let ruleHost = rule;
      let rulePort = 0;

      if (!rule.includes('/')) {
        const ipv6WithPort = /^\[([^\]]+)\]:(\d+)$/.exec(rule);
        if (ipv6WithPort) {
          ruleHost = ipv6WithPort[1];
          rulePort = Number(ipv6WithPort[2]);
        } else if ((rule.match(/:/g) || []).length === 1) {
          const idx = rule.indexOf(':');
          const maybePort = Number(rule.slice(idx + 1));
          if (Number.isInteger(maybePort) && maybePort >= 1 && maybePort <= 65535) {
            ruleHost = rule.slice(0, idx);
            rulePort = maybePort;
          }
        }
      }

      if (rulePort && target.port && rulePort !== target.port) {
        continue;
      }

      ruleHost = stripIpv6Brackets(ruleHost);
      if (!ruleHost) continue;

      if (hostname === ruleHost) return true;

      // CIDR 规则（IPv4 含简写 / IPv6）
      if (ruleHost.includes('/')) {
        if (targetIpVersion === 4 && matchIpv4Cidr(hostname, ruleHost)) return true;
        if (targetIpVersion === 6 && matchIpv6Cidr(hostname, ruleHost)) return true;
        continue;
      }

      // IPv6 等价地址比对（如 ::1 与 0:0:0:0:0:0:0:1）
      if (targetIpVersion === 6 && net.isIP(ruleHost) === 6) {
        const a = expandIpv6Words(hostname);
        const b = expandIpv6Words(ruleHost);
        if (a && b && a.every((w, i) => w === b[i])) return true;
        continue;
      }

      // 通配符规则（如 *.local、*.example.com、127.*、192.168.*）
      if (ruleHost.includes('*')) {
        if (ruleHost.startsWith('*.') && !ruleHost.slice(2).includes('*')) {
          const suffix = ruleHost.slice(1);
          if (hostname.endsWith(suffix) && hostname.length > suffix.length) return true;
          continue;
        }
        const pattern = '^' + ruleHost.split('*').map(escapeRegexLiteral).join('.*') + '$';
        if (new RegExp(pattern, 'i').test(hostname)) return true;
        continue;
      }

      // 前导点号规则（.example.com 匹配 example.com 与 *.example.com）
      if (ruleHost.startsWith('.')) {
        const bare = ruleHost.slice(1);
        if (bare && (hostname === bare || hostname.endsWith(ruleHost))) return true;
        continue;
      }

      // 非 IP 域名作为 NO_PROXY 后缀匹配（example.com 匹配 sub.example.com）
      if (targetIpVersion === 0 && net.isIP(ruleHost) === 0) {
        if (hostname.endsWith('.' + ruleHost)) return true;
      }
    }

    return false;
  }

  function selectSystemProxyForUrl(systemProxy, targetUrl) {
    if (!systemProxy || systemProxy.source === 'none') return null;
    if (shouldBypassProxy(targetUrl, systemProxy)) return null;

    const candidateUrl = targetUrl.protocol === 'https:'
      ? (systemProxy.httpsProxy || systemProxy.allProxy || systemProxy.httpProxy || systemProxy.socksProxy)
      : (systemProxy.httpProxy || systemProxy.allProxy || systemProxy.socksProxy);
    if (!candidateUrl) return null;

    const checked = validateProxyUrl(candidateUrl);
    return checked.ok && checked.parsed ? checked.parsed : null;
  }

  function buildSystemProxyInfo(systemProxy) {
    if (!systemProxy || systemProxy.source === 'none') {
      return {
        detected: false,
        proxyUrl: '',
        protocol: '',
        source: 'none',
        summary: '未检测到系统代理，将直接连接',
      };
    }

    const candidate =
      systemProxy.httpsProxy ||
      systemProxy.httpProxy ||
      systemProxy.allProxy ||
      systemProxy.socksProxy;
    const checked = validateProxyUrl(candidate);
    if (!checked.ok || !checked.parsed) {
      return {
        detected: false,
        proxyUrl: '',
        protocol: '',
        source: 'none',
        summary: '未检测到系统代理，将直接连接',
      };
    }

    const sanitizedUrl = checked.parsed.sanitizedUrl;
    const protocol = checked.parsed.protocol.replace(/:$/, '');
    const sourceLabels = {
      env: '环境变量代理',
      'macos-scutil': 'macOS 系统代理',
      'windows-reg': 'Windows 系统代理',
    };
    const label = sourceLabels[systemProxy.source] || '系统代理';
    return {
      detected: true,
      proxyUrl: sanitizedUrl,
      protocol,
      source: systemProxy.source,
      summary: `${label} ${sanitizedUrl}`,
    };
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

  function resolveTimeoutFields(src) {
    const hasSec = src.requestTimeoutSec !== undefined && src.requestTimeoutSec !== null && src.requestTimeoutSec !== '';
    const hasMs = src.requestTimeoutMs !== undefined && src.requestTimeoutMs !== null && src.requestTimeoutMs !== '';

    let requestTimeoutSec = DEFAULT_TIMEOUT_SEC;
    if (hasSec && Number.isFinite(Number(src.requestTimeoutSec))) {
      requestTimeoutSec = clampInteger(src.requestTimeoutSec, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, DEFAULT_TIMEOUT_SEC);
    } else if (hasMs && Number.isFinite(Number(src.requestTimeoutMs))) {
      requestTimeoutSec = clampInteger(Number(src.requestTimeoutMs) / 1000, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, DEFAULT_TIMEOUT_SEC);
    }

    return {
      requestTimeoutSec,
      requestTimeoutMs: requestTimeoutSec * 1000,
    };
  }

  function normalizeTokenScopeHeader(raw) {
    if (Array.isArray(raw)) raw = raw[0];
    const value = String(raw ?? '').trim().toLowerCase();
    if (value === 'read' || value === 'full') return value;
    return null;
  }

  function normalizeTokenMeta(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const scope = ALLOWED_TOKEN_SCOPES.has(raw.scope) ? raw.scope : 'unknown';
    const source = ALLOWED_TOKEN_META_SOURCES.has(raw.source) ? raw.source : 'unknown';
    const detectedAt = Number.isFinite(Number(raw.detectedAt)) && Number(raw.detectedAt) > 0
      ? Math.round(Number(raw.detectedAt))
      : Date.now();
    return {
      scope,
      source,
      kind: raw.kind ? stripControlChars(raw.kind, 64) : null,
      name: raw.name ? stripControlChars(raw.name, 128) : null,
      tokenPrefix: raw.tokenPrefix ? stripControlChars(raw.tokenPrefix, 64) : null,
      expiresAt: raw.expiresAt ? stripControlChars(raw.expiresAt, 64) : null,
      canRead: raw.canRead !== undefined ? Boolean(raw.canRead) : true,
      canMutate: raw.canMutate !== undefined ? Boolean(raw.canMutate) : scope === 'full',
      canManageCredentials: Boolean(raw.canManageCredentials),
      detectedAt,
    };
  }

  function buildTokenMeta(scope, source, extra) {
    const cleanScope = ALLOWED_TOKEN_SCOPES.has(scope) ? scope : 'unknown';
    const cleanSource = ALLOWED_TOKEN_META_SOURCES.has(source) ? source : 'unknown';
    const ext = extra && typeof extra === 'object' ? extra : {};
    return {
      scope: cleanScope,
      source: cleanSource,
      kind: ext.kind ? stripControlChars(ext.kind, 64) : null,
      name: ext.name ? stripControlChars(ext.name, 128) : null,
      tokenPrefix: ext.tokenPrefix ? stripControlChars(ext.tokenPrefix, 64) : null,
      expiresAt: ext.expiresAt ? stripControlChars(ext.expiresAt, 64) : null,
      canRead: ext.canRead !== undefined ? Boolean(ext.canRead) : true,
      canMutate: ext.canMutate !== undefined ? Boolean(ext.canMutate) : cleanScope === 'full',
      canManageCredentials: Boolean(ext.canManageCredentials),
      detectedAt: Number.isFinite(Number(ext.detectedAt)) ? Math.round(Number(ext.detectedAt)) : Date.now(),
    };
  }

  function normalizeConfigRecord(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const urlResult = validateBaseUrl(src.baseUrl ?? '');
    const baseUrl = urlResult.ok ? urlResult.value : '';
    const apiToken = stripControlChars(src.apiToken ?? '', 512);
    const customUserAgent = stripControlChars(src.customUserAgent ?? '', 160) || DEFAULT_USER_AGENT;
    const refreshCooldownSec = clampInteger(src.refreshCooldownSec, 30, 3600, DEFAULT_CONFIG.refreshCooldownSec);
    const ddnsRefreshIntervalSec = clampInteger(src.ddnsRefreshIntervalSec, 60, 86400, DEFAULT_CONFIG.ddnsRefreshIntervalSec);
    const timeoutFields = resolveTimeoutFields(src);
    const proxyUrlChecked = validateProxyUrl(src.proxyUrl ?? '');
    const proxyUrl = proxyUrlChecked.ok ? proxyUrlChecked.value : '';
    let proxyMode = ALLOWED_PROXY_MODES.has(src.proxyMode) ? src.proxyMode : DEFAULT_CONFIG.proxyMode;
    if (proxyMode === 'custom' && !proxyUrl) {
      proxyMode = 'system';
    }
    const defaultAction = ALLOWED_DEFAULT_ACTIONS.has(src.defaultAction)
      ? src.defaultAction
      : DEFAULT_CONFIG.defaultAction;
    const preferredIpVersion = ALLOWED_IP_VERSIONS.has(src.preferredIpVersion)
      ? src.preferredIpVersion
      : DEFAULT_CONFIG.preferredIpVersion;
    const tokenMeta = normalizeTokenMeta(src.tokenMeta);
    const tokenScope = ALLOWED_TOKEN_SCOPES.has(src.tokenScope)
      ? src.tokenScope
      : (tokenMeta ? tokenMeta.scope : DEFAULT_CONFIG.tokenScope);
    const dangerUndoDelaySec = clampInteger(src.dangerUndoDelaySec, 0, 60, DEFAULT_CONFIG.dangerUndoDelaySec);

    return {
      baseUrl,
      apiToken,
      customUserAgent,
      refreshCooldownSec,
      ddnsRefreshIntervalSec,
      requestTimeoutMs: timeoutFields.requestTimeoutMs,
      requestTimeoutSec: timeoutFields.requestTimeoutSec,
      proxyMode,
      proxyUrl,
      theme: ['light', 'dark'].includes(src.theme) ? src.theme : 'system',
      autoHideAfterAction: Boolean(src.autoHideAfterAction),
      defaultAction,
      showHiddenServers: Boolean(src.showHiddenServers),
      preferredIpVersion,
      compactCards: Boolean(src.compactCards),
      tokenScope,
      tokenMeta,
      dangerUndoDelaySec,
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

  function createRequestController() {
    let cancelled = false;
    let reason = null;
    const cleanups = new Set();

    return {
      isCancelled() {
        return cancelled;
      },
      getReason() {
        return reason;
      },
      addCleanup(fn) {
        if (typeof fn !== 'function') return () => {};
        if (cancelled) {
          try { fn(); } catch (_) {}
          return () => {};
        }
        cleanups.add(fn);
        return () => {
          cleanups.delete(fn);
        };
      },
      cancel(nextReason) {
        if (cancelled) return false;
        cancelled = true;
        reason = nextReason || 'CANCELLED';
        const list = Array.from(cleanups);
        cleanups.clear();
        for (const fn of list) {
          try { fn(); } catch (_) {}
        }
        return true;
      },
    };
  }

  function createSocketReader(socket) {
    let buffer = Buffer.alloc(0);
    let waiting = null;
    let closedErr = null;

    function drain() {
      if (!waiting) return;
      if (buffer.length >= waiting.n) {
        const req = waiting;
        waiting = null;
        const out = buffer.subarray(0, req.n);
        buffer = buffer.subarray(req.n);
        req.resolve(out);
      } else if (closedErr) {
        const req = waiting;
        waiting = null;
        req.reject(closedErr);
      }
    }

    function onData(chunk) {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      drain();
    }

    function onError(err) {
      if (!closedErr) closedErr = err || new Error('代理连接异常中断');
      drain();
    }

    function onClose() {
      if (!closedErr) closedErr = new Error('代理连接在握手完成前已关闭');
      drain();
    }

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.on('end', onClose);

    return {
      readExact(n) {
        if (buffer.length >= n) {
          const out = buffer.subarray(0, n);
          buffer = buffer.subarray(n);
          return Promise.resolve(out);
        }
        if (closedErr) return Promise.reject(closedErr);
        return new Promise((resolve, reject) => {
          waiting = { n, resolve, reject };
        });
      },
      detach() {
        socket.pause();
        socket.removeListener('data', onData);
        socket.removeListener('error', onError);
        socket.removeListener('close', onClose);
        socket.removeListener('end', onClose);
        if (buffer.length > 0) {
          socket.unshift(buffer);
          buffer = Buffer.alloc(0);
        }
      },
    };
  }

  function attachNoopErrorHandler(socket) {
    if (socket && typeof socket.on === 'function' && socket.listenerCount('error') === 0) {
      socket.on('error', () => {});
    }
  }

  function connectRawSocket(host, port, controller, useTls, extraTlsOptions) {
    return new Promise((resolve, reject) => {
      if (controller.isCancelled()) {
        reject(new Error('REQUEST_CANCELLED'));
        return;
      }

      const cleanHost = stripIpv6Brackets(host);
      let socket;
      try {
        if (useTls) {
          const tlsOpts = {
            host: cleanHost,
            port,
            rejectUnauthorized: true,
            ...(extraTlsOptions || {}),
          };
          if (net.isIP(cleanHost) === 0) {
            tlsOpts.servername = cleanHost;
          }
          socket = tls.connect(tlsOpts);
        } else {
          socket = net.connect({ host: cleanHost, port });
        }
      } catch (err) {
        reject(err);
        return;
      }

      let done = false;
      const readyEvent = useTls ? 'secureConnect' : 'connect';

      const removeCleanup = controller.addCleanup(() => {
        attachNoopErrorHandler(socket);
        socket.destroy();
      });

      function cleanupListeners() {
        socket.removeListener(readyEvent, onReady);
        socket.removeListener('error', onError);
        socket.removeListener('close', onClose);
      }

      function onReady() {
        if (done) return;
        done = true;
        cleanupListeners();
        attachNoopErrorHandler(socket);
        resolve({ socket, removeCleanup });
      }

      function onError(err) {
        if (done) return;
        done = true;
        cleanupListeners();
        removeCleanup();
        socket.destroy();
        reject(err);
      }

      function onClose() {
        if (done) return;
        done = true;
        cleanupListeners();
        removeCleanup();
        reject(new Error('连接在建立完成前被关闭'));
      }

      socket.on(readyEvent, onReady);
      socket.on('error', onError);
      socket.on('close', onClose);
    });
  }

  function upgradeSocketToTls(rawSocket, targetHost, controller, extraTlsOptions) {
    return new Promise((resolve, reject) => {
      if (controller.isCancelled()) {
        rawSocket.destroy();
        reject(new Error('REQUEST_CANCELLED'));
        return;
      }

      const cleanHost = stripIpv6Brackets(targetHost);
      const tlsOpts = {
        socket: rawSocket,
        rejectUnauthorized: true,
        ...(extraTlsOptions || {}),
      };
      if (net.isIP(cleanHost) === 0) {
        tlsOpts.servername = cleanHost;
      }

      let tlsSocket;
      try {
        tlsSocket = tls.connect(tlsOpts);
        if (typeof rawSocket.resume === 'function') {
          rawSocket.resume();
        }
      } catch (err) {
        rawSocket.destroy();
        reject(err);
        return;
      }

      let done = false;
      const removeCleanup = controller.addCleanup(() => {
        attachNoopErrorHandler(tlsSocket);
        tlsSocket.destroy();
      });

      function cleanupListeners() {
        tlsSocket.removeListener('secureConnect', onSecure);
        tlsSocket.removeListener('error', onError);
        tlsSocket.removeListener('close', onClose);
      }

      function onSecure() {
        if (done) return;
        done = true;
        cleanupListeners();
        attachNoopErrorHandler(tlsSocket);
        resolve({ socket: tlsSocket, removeCleanup });
      }

      function onError(err) {
        if (done) return;
        done = true;
        cleanupListeners();
        removeCleanup();
        tlsSocket.destroy();
        reject(err);
      }

      function onClose() {
        if (done) return;
        done = true;
        cleanupListeners();
        removeCleanup();
        reject(new Error('TLS 握手未完成，连接已关闭'));
      }

      tlsSocket.on('secureConnect', onSecure);
      tlsSocket.on('error', onError);
      tlsSocket.on('close', onClose);
    });
  }

  function buildProxyAuthHeader(proxy) {
    if (!proxy || (!proxy.username && !proxy.password)) return '';
    const token = Buffer.from(`${proxy.username || ''}:${proxy.password || ''}`, 'utf8').toString('base64');
    return `Basic ${token}`;
  }

  async function dialHttpConnectTunnel(proxy, targetHost, targetPort, controller, extraTlsOptions) {
    const conn = await connectRawSocket(
      proxy.hostname,
      proxy.port,
      controller,
      proxy.protocol === 'https:',
      extraTlsOptions
    );
    const proxySocket = conn.socket;

    return new Promise((resolve, reject) => {
      if (controller.isCancelled()) {
        proxySocket.destroy();
        reject(new Error('REQUEST_CANCELLED'));
        return;
      }

      const authority = formatHostPort(targetHost, targetPort);
      const authHeader = buildProxyAuthHeader(proxy);
      const reqLines = [
        `CONNECT ${authority} HTTP/1.1`,
        `Host: ${authority}`,
        'Proxy-Connection: Keep-Alive',
      ];
      if (authHeader) {
        reqLines.push(`Proxy-Authorization: ${authHeader}`);
      }
      reqLines.push('', '');

      let headerBuf = Buffer.alloc(0);
      let done = false;

      function cleanup() {
        proxySocket.removeListener('data', onData);
        proxySocket.removeListener('error', onError);
        proxySocket.removeListener('close', onClose);
        proxySocket.removeListener('end', onClose);
      }

      function fail(err) {
        if (done) return;
        done = true;
        cleanup();
        proxySocket.destroy();
        reject(err);
      }

      function onData(chunk) {
        headerBuf = headerBuf.length === 0 ? chunk : Buffer.concat([headerBuf, chunk]);
        const boundary = headerBuf.indexOf('\r\n\r\n');
        if (boundary === -1) {
          if (headerBuf.length > MAX_CONNECT_HEADER_BYTES) {
            fail(new Error('代理 CONNECT 响应头超出长度限制'));
          }
          return;
        }

        const headText = headerBuf.subarray(0, boundary).toString('latin1');
        const leftover = headerBuf.subarray(boundary + 4);
        const firstLine = headText.split('\r\n')[0] || '';
        const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(firstLine);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;

        if (statusCode !== 200) {
          const err = new Error(
            statusCode === 407
              ? '代理认证失败（HTTP 407）'
              : `代理 CONNECT 隧道建立失败（HTTP ${statusCode || '未知'}）`
          );
          err.code = statusCode === 407 ? 'PROXY_AUTH_FAILED' : 'PROXY_CONNECT_FAILED';
          fail(err);
          return;
        }

        done = true;
        proxySocket.pause();
        cleanup();
        if (leftover.length > 0) {
          proxySocket.unshift(leftover);
        }
        attachNoopErrorHandler(proxySocket);
        resolve(proxySocket);
      }

      function onError(err) {
        fail(err || new Error('代理 CONNECT 握手失败'));
      }

      function onClose() {
        fail(new Error('代理在 CONNECT 握手完成前关闭了连接'));
      }

      proxySocket.on('data', onData);
      proxySocket.on('error', onError);
      proxySocket.on('close', onClose);
      proxySocket.on('end', onClose);

      proxySocket.write(reqLines.join('\r\n'));
    });
  }

  function encodeSocks5ConnectRequest(targetHost, targetPort) {
    const cleanHost = stripIpv6Brackets(targetHost);
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);

    const ipVer = net.isIP(cleanHost);
    if (ipVer === 4) {
      const octets = cleanHost.split('.').map((n) => Number(n));
      return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01]), Buffer.from(octets), portBuf]);
    }
    if (ipVer === 6) {
      const words = expandIpv6Words(cleanHost);
      if (words) {
        const addrBuf = Buffer.alloc(16);
        for (let i = 0; i < 8; i++) {
          addrBuf.writeUInt16BE(words[i], i * 2);
        }
        return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x04]), addrBuf, portBuf]);
      }
    }

    // 域名统一使用 ATYP = 0x03（远程 DNS 解析），绕过本机 DNS 污染与黑洞
    const hostBuf = Buffer.from(cleanHost, 'utf8');
    if (hostBuf.length === 0 || hostBuf.length > 255) {
      throw new Error('目标域名长度超出 SOCKS5 协议限制');
    }
    return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]);
  }

  async function dialSocks5Tunnel(proxy, targetHost, targetPort, controller) {
    const conn = await connectRawSocket(proxy.hostname, proxy.port, controller, false, null);
    const proxySocket = conn.socket;
    const reader = createSocketReader(proxySocket);

    try {
      const hasAuth = Boolean(proxy.username || proxy.password);
      const greeting = hasAuth
        ? Buffer.from([0x05, 0x02, 0x00, 0x02])
        : Buffer.from([0x05, 0x01, 0x00]);
      proxySocket.write(greeting);

      const methodReply = await reader.readExact(2);
      if (methodReply[0] !== 0x05) {
        throw new Error('SOCKS5 代理返回了非法协议版本');
      }
      const chosenMethod = methodReply[1];
      if (chosenMethod === 0xff) {
        throw new Error('SOCKS5 代理拒绝了所有认证方式');
      }

      if (chosenMethod === 0x02) {
        const userBuf = Buffer.from(proxy.username || '', 'utf8');
        const passBuf = Buffer.from(proxy.password || '', 'utf8');
        if (userBuf.length > 255 || passBuf.length > 255) {
          throw new Error('SOCKS5 代理用户名或密码长度超出协议上限');
        }
        const authPacket = Buffer.concat([
          Buffer.from([0x01, userBuf.length]),
          userBuf,
          Buffer.from([passBuf.length]),
          passBuf,
        ]);
        proxySocket.write(authPacket);

        const authReply = await reader.readExact(2);
        if (authReply[1] !== 0x00) {
          const authErr = new Error('SOCKS5 代理账号密码认证失败');
          authErr.code = 'PROXY_AUTH_FAILED';
          throw authErr;
        }
      } else if (chosenMethod !== 0x00) {
        throw new Error(`SOCKS5 代理要求不支持的认证方式（${chosenMethod}）`);
      }

      const connectPacket = encodeSocks5ConnectRequest(targetHost, targetPort);
      proxySocket.write(connectPacket);

      const replyHead = await reader.readExact(4);
      if (replyHead[0] !== 0x05) {
        throw new Error('SOCKS5 CONNECT 响应协议版本无效');
      }
      const rep = replyHead[1];
      const atyp = replyHead[3];
      if (atyp === 0x01) {
        await reader.readExact(6);
      } else if (atyp === 0x03) {
        const lenBuf = await reader.readExact(1);
        await reader.readExact(lenBuf[0] + 2);
      } else if (atyp === 0x04) {
        await reader.readExact(18);
      } else if (rep === 0x00) {
        throw new Error(`SOCKS5 代理返回未知地址类型（${atyp}）`);
      }

      if (rep !== 0x00) {
        const reason = SOCKS5_REPLY_LABELS[rep] || `错误码 0x${rep.toString(16)}`;
        const repErr = new Error(`SOCKS5 代理连接目标失败：${reason}`);
        repErr.code = 'SOCKS5_CONNECT_FAILED';
        throw repErr;
      }

      reader.detach();
      attachNoopErrorHandler(proxySocket);
      return proxySocket;
    } catch (err) {
      reader.detach();
      proxySocket.destroy();
      throw err;
    }
  }

  function classifyHttpErrorCode(statusCode, apiCode) {
    const codeStr = String(apiCode || '').trim().toLowerCase();
    if (statusCode === 403 && (codeStr === 'insufficient_scope' || codeStr === 'credential_modification_forbidden')) {
      return 'FORBIDDEN_READONLY';
    }
    if (statusCode === 401 || statusCode === 403) return 'AUTH_FAILED';
    if (statusCode === 400 || statusCode === 422) return 'VALIDATION_ERROR';
    if (statusCode === 404) return 'NOT_FOUND';
    if (statusCode === 409) return 'CONFLICT';
    if (statusCode === 429) return 'RATE_LIMITED';
    return 'HTTP_ERROR';
  }

  function classifyApiBodyErrorCode(apiCode) {
    const codeStr = String(apiCode || '').trim().toLowerCase();
    if (codeStr === 'insufficient_scope' || codeStr === 'credential_modification_forbidden') {
      return 'FORBIDDEN_READONLY';
    }
    if (codeStr === 'unauthorized' || codeStr === 'invalid_api_token') return 'AUTH_FAILED';
    if (codeStr === 'validation_error' || codeStr === 'bad_request' || codeStr === 'invalid_input') {
      return 'VALIDATION_ERROR';
    }
    if (codeStr === 'not_found') return 'NOT_FOUND';
    if (codeStr === 'conflict') return 'CONFLICT';
    return 'HTTP_ERROR';
  }

  function performHttpJsonRequest({
    url,
    method = 'GET',
    body,
    token,
    userAgent,
    etag,
    timeoutMs,
    minTimeoutMs = 2000,
    resolveRoute,
    controller: externalController,
    cancelMessage = '已取消请求',
    extraTlsOptions,
  }) {
    const startedAt = Date.now();
    const upperMethod = String(method || 'GET').trim().toUpperCase();
    if (!ALLOWED_HTTP_METHODS.has(upperMethod)) {
      return Promise.resolve({
        ok: false,
        status: 0,
        errorCode: 'VALIDATION_ERROR',
        message: `不支持的 HTTP 方法：${upperMethod}`,
        routeLabel: '直连',
        elapsedMs: 0,
      });
    }

    const isReadMethod = upperMethod === 'GET';
    let bodyBuffer = null;
    if (body !== undefined && !isReadMethod) {
      try {
        bodyBuffer = Buffer.from(JSON.stringify(body), 'utf8');
      } catch (serErr) {
        return Promise.resolve({
          ok: false,
          status: 0,
          errorCode: 'VALIDATION_ERROR',
          message: `请求体 JSON 序列化失败：${serErr?.message || String(serErr)}`,
          routeLabel: '直连',
          elapsedMs: 0,
        });
      }
    }

    const effectiveTimeout = clampInteger(timeoutMs, minTimeoutMs, MAX_TIMEOUT_SEC * 1000, DEFAULT_CONFIG.requestTimeoutMs);
    const deadlineAt = startedAt + effectiveTimeout;
    const internalController = createRequestController();

    return new Promise((resolve) => {
      let settled = false;
      let currentRouteLabel = '直连';
      let wallTimer = null;
      let unlinkExternal = () => {};

      function finish(result) {
        if (settled) return;
        settled = true;
        if (wallTimer) {
          clearTimeout(wallTimer);
          wallTimer = null;
        }
        unlinkExternal();
        internalController.cancel('SETTLED');
        resolve({
          ...result,
          routeLabel: result.routeLabel || currentRouteLabel,
          elapsedMs: result.elapsedMs !== undefined ? result.elapsedMs : (Date.now() - startedAt),
        });
      }

      if (externalController) {
        if (externalController.isCancelled()) {
          finish({
            ok: false,
            status: 0,
            errorCode: 'CANCELLED',
            message: cancelMessage,
          });
          return;
        }
        unlinkExternal = externalController.addCleanup(() => {
          internalController.cancel('CANCELLED');
          finish({
            ok: false,
            status: 0,
            errorCode: 'CANCELLED',
            message: cancelMessage,
          });
        });
      }

      wallTimer = setTimeout(() => {
        internalController.cancel('TIMEOUT');
        finish({
          ok: false,
          status: 0,
          errorCode: 'TIMEOUT',
          message: `请求超时（${formatTimeoutSec(effectiveTimeout)}，走线：${currentRouteLabel}）`,
        });
      }, effectiveTimeout);
      if (typeof wallTimer.unref === 'function') {
        wallTimer.unref();
      }

      async function executeHop(targetUrlText, redirectCount) {
        if (settled || internalController.isCancelled()) return;

        let parsedUrl;
        try {
          parsedUrl = new URL(targetUrlText);
        } catch (_) {
          finish({
            ok: false,
            status: 0,
            errorCode: 'INVALID_URL',
            message: '请求地址无效',
          });
          return;
        }

        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          finish({
            ok: false,
            status: 0,
            errorCode: 'INVALID_URL',
            message: '仅支持 http/https 请求',
          });
          return;
        }

        let route = { proxy: null, routeLabel: '直连' };
        if (typeof resolveRoute === 'function') {
          try {
            route = (await resolveRoute(parsedUrl, internalController)) || route;
          } catch (routeErr) {
            if (settled || internalController.isCancelled()) return;
            finish({
              ok: false,
              status: 0,
              errorCode: routeErr?.errorCode || 'NETWORK_ERROR',
              message: scrubCredentialText(routeErr?.message || '代理解析失败'),
            });
            return;
          }
        }
        if (settled || internalController.isCancelled()) return;

        currentRouteLabel = route.routeLabel || '直连';
        if (Date.now() >= deadlineAt) {
          internalController.cancel('TIMEOUT');
          finish({
            ok: false,
            status: 0,
            errorCode: 'TIMEOUT',
            message: `请求超时（${formatTimeoutSec(effectiveTimeout)}，走线：${currentRouteLabel}）`,
          });
          return;
        }

        const proxy = route.proxy || null;
        const targetHost = stripIpv6Brackets(parsedUrl.hostname);
        const targetPort = parsedUrl.port
          ? Number(parsedUrl.port)
          : (parsedUrl.protocol === 'https:' ? 443 : 80);
        const requestPath = `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`;

        const headers = {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate, br',
          'User-Agent': userAgent || DEFAULT_USER_AGENT,
          Connection: 'close',
        };
        if (isReadMethod && etag) {
          headers['If-None-Match'] = etag;
        }
        if (bodyBuffer) {
          headers['Content-Type'] = 'application/json; charset=utf-8';
          headers['Content-Length'] = String(bodyBuffer.length);
        }

        let transport = parsedUrl.protocol === 'https:' ? https : http;
        let reqOptions;
        let tunnelSocket = null;

        try {
          if (!proxy) {
            reqOptions = {
              protocol: parsedUrl.protocol,
              hostname: targetHost,
              port: targetPort,
              path: requestPath,
              method: upperMethod,
              headers,
              agent: false,
              ...(parsedUrl.protocol === 'https:' && extraTlsOptions ? extraTlsOptions : {}),
            };
          } else if (proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:') {
            const rawTunnel = await dialSocks5Tunnel(proxy, targetHost, targetPort, internalController);
            if (settled || internalController.isCancelled()) {
              rawTunnel.destroy();
              return;
            }
            if (parsedUrl.protocol === 'https:') {
              const upgraded = await upgradeSocketToTls(rawTunnel, targetHost, internalController, extraTlsOptions);
              tunnelSocket = upgraded.socket;
            } else {
              tunnelSocket = rawTunnel;
            }
            headers.Host = parsedUrl.host;
            reqOptions = {
              hostname: targetHost,
              port: targetPort,
              path: requestPath,
              method: upperMethod,
              headers,
              createConnection: () => tunnelSocket,
            };
          } else if (parsedUrl.protocol === 'https:') {
            const rawTunnel = await dialHttpConnectTunnel(proxy, targetHost, targetPort, internalController, extraTlsOptions);
            if (settled || internalController.isCancelled()) {
              rawTunnel.destroy();
              return;
            }
            const upgraded = await upgradeSocketToTls(rawTunnel, targetHost, internalController, extraTlsOptions);
            tunnelSocket = upgraded.socket;
            headers.Host = parsedUrl.host;
            reqOptions = {
              hostname: targetHost,
              port: targetPort,
              path: requestPath,
              method: upperMethod,
              headers,
              createConnection: () => tunnelSocket,
            };
          } else {
            // 目标为 http:// 且走 http:// 或 https:// 代理：直接发送绝对 URI 请求
            transport = proxy.protocol === 'https:' ? https : http;
            headers.Host = parsedUrl.host;
            const authHeader = buildProxyAuthHeader(proxy);
            if (authHeader) {
              headers['Proxy-Authorization'] = authHeader;
            }
            reqOptions = {
              protocol: proxy.protocol,
              hostname: stripIpv6Brackets(proxy.hostname),
              port: proxy.port,
              path: parsedUrl.toString(),
              method: upperMethod,
              headers,
              agent: false,
              ...(proxy.protocol === 'https:' && extraTlsOptions ? extraTlsOptions : {}),
            };
            if (proxy.protocol === 'https:' && net.isIP(stripIpv6Brackets(proxy.hostname)) === 0) {
              reqOptions.servername = stripIpv6Brackets(proxy.hostname);
            }
          }
        } catch (dialErr) {
          if (settled || internalController.isCancelled()) return;
          const detail = scrubCredentialText(dialErr?.code || dialErr?.message || String(dialErr));
          finish({
            ok: false,
            status: 0,
            errorCode: 'NETWORK_ERROR',
            message: `网络连接失败：${detail}（走线：${currentRouteLabel}）`,
          });
          return;
        }

        if (settled || internalController.isCancelled()) {
          if (tunnelSocket) tunnelSocket.destroy();
          return;
        }

        let req;
        let redirected = false;
        try {
          req = transport.request(reqOptions, (res) => {
            const statusCode = res.statusCode || 0;
            const resHeaders = res.headers || {};
            const tokenScopeHeader = normalizeTokenScopeHeader(resHeaders['x-cfsm-token-scope']);

            // 读请求允许 301/302/307/308 同主机安全重定向；写请求仅允许 307/308 保留方法体，禁止跨方法跳转防误写
            const canFollowRedirect = isReadMethod
              ? (statusCode === 301 || statusCode === 302 || statusCode === 307 || statusCode === 308)
              : (statusCode === 307 || statusCode === 308);
            if (canFollowRedirect && resHeaders.location && redirectCount < MAX_REDIRECTS) {
              res.resume();
              try {
                const nextUrl = new URL(resHeaders.location, parsedUrl);
                const sameHost = nextUrl.hostname === parsedUrl.hostname;
                const safeProtocol = nextUrl.protocol === 'https:' || nextUrl.protocol === parsedUrl.protocol;
                if (sameHost && safeProtocol) {
                  redirected = true;
                  if (tunnelSocket) {
                    attachNoopErrorHandler(tunnelSocket);
                    tunnelSocket.destroy();
                    tunnelSocket = null;
                  }
                  void executeHop(nextUrl.toString(), redirectCount + 1);
                  return;
                }
              } catch (_) {
                // 忽略非法跳转并落入常规错误处理
              }
            }

            if (statusCode === 304) {
              res.resume();
              if (tunnelSocket) tunnelSocket.destroy();
              finish({
                ok: true,
                status: 304,
                notModified: true,
                etag: typeof resHeaders.etag === 'string' ? resHeaders.etag : (etag || ''),
                tokenScopeHeader,
                body: null,
              });
              return;
            }

            const chunks = [];
            let totalBytes = 0;

            res.on('data', (chunk) => {
              if (settled || internalController.isCancelled()) return;
              totalBytes += chunk.length;
              if (totalBytes > MAX_RESPONSE_BYTES) {
                req.destroy();
                if (tunnelSocket) tunnelSocket.destroy();
                finish({
                  ok: false,
                  status: statusCode,
                  errorCode: 'HTTP_ERROR',
                  tokenScopeHeader,
                  message: '服务端响应体超出安全上限（8MB）',
                });
                return;
              }
              chunks.push(chunk);
            });

            res.on('error', (err) => {
              if (settled || redirected || internalController.isCancelled()) return;
              finish({
                ok: false,
                status: statusCode,
                errorCode: 'NETWORK_ERROR',
                tokenScopeHeader,
                message: `读取响应失败：${scrubCredentialText(err?.message || String(err))}（走线：${currentRouteLabel}）`,
              });
            });

            res.on('end', () => {
              if (settled || internalController.isCancelled()) return;
              if (tunnelSocket) tunnelSocket.destroy();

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
                  tokenScopeHeader,
                  message: `响应解压失败：${decodeErr?.message || String(decodeErr)}`,
                });
                return;
              }

              if (isWafOrHtmlResponse(resHeaders, bodyText)) {
                finish({
                  ok: false,
                  status: statusCode,
                  errorCode: 'WAF_BLOCKED',
                  tokenScopeHeader,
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

              const apiErrorCode = String(parsedJson?.error?.code || '').trim();

              if (statusCode === 429) {
                const retryAfter = resHeaders['retry-after'] ? `（请 ${resHeaders['retry-after']} 秒后重试）` : '';
                finish({
                  ok: false,
                  status: statusCode,
                  errorCode: 'RATE_LIMITED',
                  apiErrorCode,
                  tokenScopeHeader,
                  message: `请求过于频繁被限流${retryAfter}`,
                });
                return;
              }

              if (statusCode < 200 || statusCode >= 300) {
                const errorCode = classifyHttpErrorCode(statusCode, apiErrorCode);
                const defaultMsg =
                  errorCode === 'FORBIDDEN_READONLY' && apiErrorCode === 'insufficient_scope'
                    ? '当前为只读令牌（scope: read），需要完整读写令牌（scope: full）才能执行此操作'
                    : extractApiErrorMessage(parsedJson, statusCode);
                finish({
                  ok: false,
                  status: statusCode,
                  errorCode,
                  apiErrorCode,
                  tokenScopeHeader,
                  message: defaultMsg,
                  body: parsedJson,
                });
                return;
              }

              if (statusCode === 204) {
                finish({
                  ok: true,
                  status: 204,
                  notModified: false,
                  etag: typeof resHeaders.etag === 'string' ? resHeaders.etag : '',
                  tokenScopeHeader,
                  body: { ok: true, data: {} },
                });
                return;
              }

              if (!parsedJson || typeof parsedJson !== 'object') {
                finish({
                  ok: false,
                  status: statusCode,
                  errorCode: 'HTTP_ERROR',
                  tokenScopeHeader,
                  message: '服务端返回了非 JSON 响应',
                });
                return;
              }

              if (parsedJson.ok === false) {
                const errorCode = classifyApiBodyErrorCode(apiErrorCode);
                finish({
                  ok: false,
                  status: statusCode,
                  errorCode,
                  apiErrorCode,
                  tokenScopeHeader,
                  message: extractApiErrorMessage(parsedJson, statusCode),
                  body: parsedJson,
                });
                return;
              }

              finish({
                ok: true,
                status: statusCode,
                notModified: false,
                etag: typeof resHeaders.etag === 'string' ? resHeaders.etag : '',
                tokenScopeHeader,
                body: parsedJson,
              });
            });
          });
        } catch (reqErr) {
          if (tunnelSocket) tunnelSocket.destroy();
          finish({
            ok: false,
            status: 0,
            errorCode: 'NETWORK_ERROR',
            message: `发起请求失败：${scrubCredentialText(reqErr?.message || String(reqErr))}（走线：${currentRouteLabel}）`,
          });
          return;
        }

        internalController.addCleanup(() => {
          try { req.destroy(); } catch (_) {}
          if (req.socket) {
            attachNoopErrorHandler(req.socket);
            try { req.socket.destroy(); } catch (_) {}
          }
          if (tunnelSocket) {
            attachNoopErrorHandler(tunnelSocket);
            try { tunnelSocket.destroy(); } catch (_) {}
          }
        });

        req.on('socket', (sock) => {
          internalController.addCleanup(() => {
            attachNoopErrorHandler(sock);
            try { sock.destroy(); } catch (_) {}
          });
          if (sock === tunnelSocket && typeof sock.resume === 'function') {
            sock.resume();
          }
        });

        req.on('error', (err) => {
          if (settled || redirected || internalController.isCancelled()) return;
          const detail = scrubCredentialText(err?.code || err?.message || String(err));
          finish({
            ok: false,
            status: 0,
            errorCode: 'NETWORK_ERROR',
            message: `网络连接失败：${detail}（走线：${currentRouteLabel}）`,
          });
        });

        if (bodyBuffer) {
          req.write(bodyBuffer);
        }
        req.end();
      }

      void executeHop(url, 0);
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

  function extractMeTokenMeta(responseBody, scopeHeader) {
    const data = responseBody && typeof responseBody.data === 'object' && responseBody.data !== null
      ? responseBody.data
      : responseBody;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const rawScope = normalizeTokenScopeHeader(data.scope);
    const caps = data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : null;
    const effectiveScope = rawScope || (caps ? (caps.can_mutate ? 'full' : 'read') : null) || scopeHeader;
    if (!effectiveScope) return null;
    return buildTokenMeta(effectiveScope, rawScope || caps ? 'me' : 'header', {
      kind: data.kind ?? null,
      name: data.name ?? null,
      tokenPrefix: data.token_prefix ?? data.tokenPrefix ?? null,
      expiresAt: data.expires_at ?? data.expiresAt ?? null,
      canRead: caps && caps.can_read !== undefined ? Boolean(caps.can_read) : true,
      canMutate: caps && caps.can_mutate !== undefined ? Boolean(caps.can_mutate) : effectiveScope === 'full',
      canManageCredentials: caps && caps.can_manage_credentials !== undefined ? Boolean(caps.can_manage_credentials) : false,
      detectedAt: Date.now(),
    });
  }

  function extractMcpTokenMeta(responseBody) {
    if (!responseBody || typeof responseBody !== 'object') return null;
    const result = responseBody.result && typeof responseBody.result === 'object'
      ? responseBody.result
      : (responseBody.data && typeof responseBody.data === 'object' ? responseBody.data : null);
    const tools = Array.isArray(result?.tools) ? result.tools : null;
    if (!tools) return null;
    const hasWriteTool = tools.some((tool) => tool && typeof tool.name === 'string' && WRITE_MCP_TOOL_NAMES.has(tool.name));
    if (hasWriteTool) {
      return buildTokenMeta('full', 'mcp', {
        canRead: true,
        canMutate: true,
        canManageCredentials: false,
      });
    }
    if (tools.length > 0) {
      return buildTokenMeta('read', 'mcp', {
        canRead: true,
        canMutate: false,
        canManageCredentials: false,
      });
    }
    return null;
  }

  function extractAgentCommandResult(responseBody, fallbackMode, fallbackTargetOs) {
    if (!responseBody) return null;
    if (typeof responseBody === 'string') {
      const cmd = responseBody.trim();
      if (!cmd) return null;
      return {
        command: cmd,
        mode: fallbackMode || 'install',
        targetOs: fallbackTargetOs || 'linux',
      };
    }
    const data = responseBody.data && typeof responseBody.data === 'object'
      ? responseBody.data
      : responseBody;
    if (typeof data === 'string') {
      const cmd = data.trim();
      return cmd ? { command: cmd, mode: fallbackMode || 'install', targetOs: fallbackTargetOs || 'linux' } : null;
    }
    if (!data || typeof data !== 'object') return null;
    const command = String(data.command || data.script || '').trim();
    if (!command) return null;
    const warnings = Array.isArray(data.warnings)
      ? data.warnings.map((w) => String(w || '').trim()).filter(Boolean)
      : undefined;
    const autoDiscoveryEnabled =
      data.auto_discovery_enabled !== undefined
        ? Boolean(data.auto_discovery_enabled)
        : (data.autoDiscoveryEnabled !== undefined ? Boolean(data.autoDiscoveryEnabled) : undefined);
    return {
      command,
      mode: String(data.mode || fallbackMode || 'install'),
      targetOs: String(data.target_os || data.targetOs || fallbackTargetOs || 'linux'),
      ...(warnings && warnings.length > 0 ? { warnings } : {}),
      ...(autoDiscoveryEnabled !== undefined ? { autoDiscoveryEnabled } : {}),
    };
  }

  function extractDdnsSyncResult(responseBody) {
    const data = responseBody && typeof responseBody.data === 'object' && responseBody.data !== null
      ? responseBody.data
      : (responseBody && typeof responseBody === 'object' ? responseBody : {});
    const rawItems = Array.isArray(data.results)
      ? data.results
      : Array.isArray(data.items)
        ? data.items
        : Array.isArray(data)
          ? data
          : [];
    const items = rawItems.map((entry) => {
      const rec = entry && typeof entry === 'object' ? entry : {};
      const status = String(rec.status || (rec.error ? 'error' : (rec.changed ? 'updated' : 'ok')));
      return {
        server_id: String(rec.server_id ?? rec.serverId ?? ''),
        ...(rec.server_name ? { server_name: String(rec.server_name) } : {}),
        status,
        changed: Boolean(rec.changed || status === 'updated' || status === 'synced'),
        ...(Array.isArray(rec.domains) ? { domains: rec.domains.map((d) => String(d)) } : {}),
        ...(rec.ipv4 ? { ipv4: String(rec.ipv4) } : {}),
        ...(rec.ipv6 ? { ipv6: String(rec.ipv6) } : {}),
        ...(rec.error ? { error: String(rec.error) } : {}),
      };
    });
    const changedCount = typeof data.changed === 'number'
      ? data.changed
      : typeof data.changed_count === 'number'
        ? data.changed_count
        : items.filter((item) => item.changed).length;
    const failedCount = typeof data.failed === 'number'
      ? data.failed
      : typeof data.failed_count === 'number'
        ? data.failed_count
        : items.filter((item) => item.status === 'error' || item.status === 'failed' || Boolean(item.error)).length;
    const skippedCount = typeof data.skipped === 'number'
      ? data.skipped
      : typeof data.skipped_count === 'number'
        ? data.skipped_count
        : items.filter((item) => item.status === 'skipped' || item.status === 'unchanged').length;
    const syncedCount = typeof data.synced === 'number'
      ? data.synced
      : typeof data.total === 'number'
        ? data.total
        : items.length;
    return {
      syncedCount,
      changedCount,
      failedCount,
      skippedCount,
      items,
      raw: data && typeof data === 'object' && !Array.isArray(data) ? data : undefined,
    };
  }

  function findSnapshotDdnsForServer(snapshot, serverId) {
    if (!snapshot || !serverId) return null;
    if (Array.isArray(snapshot.ddnsItems)) {
      const found = snapshot.ddnsItems.find((item) => {
        if (!item || typeof item !== 'object') return false;
        const sid = item.server_id ?? item.serverId;
        return sid != null && String(sid).trim() === serverId;
      });
      if (found) return found;
    }
    if (Array.isArray(snapshot.rawServers)) {
      const srv = snapshot.rawServers.find((item) => item && String(item.id) === serverId);
      if (srv && srv.ddns && typeof srv.ddns === 'object') return srv.ddns;
    }
    return null;
  }

  function createRuntime(deps = {}) {
    // 宿主可能在 preload 执行后才注入 utools。
    function host() {
      if (deps.utoolsApi !== undefined) return deps.utoolsApi;
      return typeof window !== 'undefined' ? window.utools : undefined;
    }

    const platformName = deps.platform || process.platform;
    const execFileFn = deps.execFile || childProcess.execFile;
    const execFileSyncFn = deps.execFileSync || childProcess.execFileSync;
    const readClipboardOverride = typeof deps.readClipboardText === 'function' ? deps.readClipboardText : null;
    const envSource = deps.env !== undefined ? deps.env : process.env;
    const minTimeoutMs = typeof deps.minTimeoutMs === 'number' && deps.minTimeoutMs > 0 ? deps.minTimeoutMs : 2000;
    const overrideTimeoutMs = typeof deps.timeoutMs === 'number' && deps.timeoutMs > 0 ? deps.timeoutMs : undefined;
    const systemProxyTtlMs =
      typeof deps.systemProxyCacheTtlMs === 'number' && deps.systemProxyCacheTtlMs >= 0
        ? deps.systemProxyCacheTtlMs
        : SYSTEM_PROXY_CACHE_TTL_MS;
    const extraTlsOptions = deps.tlsOptions || (deps.tlsCa ? { ca: deps.tlsCa } : undefined);

    let systemProxyCache = null;
    let systemProxyCacheAt = 0;
    let systemProxyInFlight = null;

    function probeOsSystemProxy() {
      const envProxy = parseEnvProxy(envSource);
      if (envProxy.source === 'env') {
        return Promise.resolve(envProxy);
      }

      if (platformName === 'darwin') {
        return new Promise((resolve) => {
          try {
            execFileFn('scutil', ['--proxy'], { shell: false, timeout: SYSTEM_PROXY_EXEC_TIMEOUT_MS }, (err, stdout) => {
              if (err) {
                resolve({
                  source: 'none',
                  httpProxy: '',
                  httpsProxy: '',
                  allProxy: '',
                  socksProxy: '',
                  exceptions: [],
                  excludeSimpleHostnames: false,
                });
                return;
              }
              resolve(parseMacScutilProxy(stdout));
            });
          } catch (_) {
            resolve({
              source: 'none',
              httpProxy: '',
              httpsProxy: '',
              allProxy: '',
              socksProxy: '',
              exceptions: [],
              excludeSimpleHostnames: false,
            });
          }
        });
      }

      if (platformName === 'win32') {
        const regKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
        return new Promise((resolve) => {
          try {
            execFileFn('reg', ['query', regKey], { shell: false, timeout: SYSTEM_PROXY_EXEC_TIMEOUT_MS }, (err, stdout) => {
              if (err) {
                resolve({
                  source: 'none',
                  httpProxy: '',
                  httpsProxy: '',
                  allProxy: '',
                  socksProxy: '',
                  exceptions: [],
                  excludeSimpleHostnames: false,
                });
                return;
              }
              resolve(parseWindowsRegProxy(stdout));
            });
          } catch (_) {
            resolve({
              source: 'none',
              httpProxy: '',
              httpsProxy: '',
              allProxy: '',
              socksProxy: '',
              exceptions: [],
              excludeSimpleHostnames: false,
            });
          }
        });
      }

      return Promise.resolve({
        source: 'none',
        httpProxy: '',
        httpsProxy: '',
        allProxy: '',
        socksProxy: '',
        exceptions: [],
        excludeSimpleHostnames: false,
      });
    }

    function detectSystemProxy(forceRefresh = false) {
      const now = Date.now();
      if (!forceRefresh && systemProxyCache && (now - systemProxyCacheAt) < systemProxyTtlMs) {
        return Promise.resolve(systemProxyCache);
      }
      if (!forceRefresh && systemProxyInFlight) {
        return systemProxyInFlight;
      }

      const promise = probeOsSystemProxy().then((detected) => {
        systemProxyCache = detected;
        systemProxyCacheAt = Date.now();
        return detected;
      }).finally(() => {
        if (systemProxyInFlight === promise) {
          systemProxyInFlight = null;
        }
      });

      if (!forceRefresh) {
        systemProxyInFlight = promise;
      }
      return promise;
    }

    async function getSystemProxyInfo(options = {}) {
      const detected = await detectSystemProxy(Boolean(options && options.force));
      return buildSystemProxyInfo(detected);
    }

    function createRouteResolver(proxyMode, proxyUrl, forceSystemProxyRefresh = false) {
      let cachedCustomParsed = null;
      if (proxyMode === 'custom') {
        const checked = validateProxyUrl(proxyUrl);
        if (!checked.ok || !checked.parsed) {
          const err = new Error(checked.message || '自定义代理地址无效');
          err.errorCode = 'INVALID_PROXY';
          return () => Promise.reject(err);
        }
        cachedCustomParsed = checked.parsed;
      }

      let refreshedOnce = false;
      return async (targetUrl) => {
        if (proxyMode === 'direct') {
          return { proxy: null, routeLabel: '直连' };
        }
        if (proxyMode === 'custom') {
          return {
            proxy: cachedCustomParsed,
            routeLabel: `自定义代理 ${cachedCustomParsed.sanitizedUrl}`,
          };
        }
        const shouldForce = forceSystemProxyRefresh && !refreshedOnce;
        refreshedOnce = true;
        const sysProxy = await detectSystemProxy(shouldForce);
        const selected = selectSystemProxyForUrl(sysProxy, targetUrl);
        if (!selected) {
          return { proxy: null, routeLabel: '直连' };
        }
        return {
          proxy: selected,
          routeLabel: `系统代理 ${selected.sanitizedUrl}`,
        };
      };
    }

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
      if (hasOwn(partial, 'baseUrl')) {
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

      let nextProxyMode = current.proxyMode;
      if (hasOwn(partial, 'proxyMode')) {
        if (!ALLOWED_PROXY_MODES.has(partial.proxyMode)) {
          return {
            ok: false,
            errorCode: 'INVALID_CONFIG',
            message: '代理模式仅支持 system、direct 或 custom',
          };
        }
        nextProxyMode = partial.proxyMode;
      }

      let nextProxyUrl = current.proxyUrl;
      if (hasOwn(partial, 'proxyUrl')) {
        const checkedProxy = validateProxyUrl(partial.proxyUrl);
        if (!checkedProxy.ok) {
          return {
            ok: false,
            errorCode: checkedProxy.errorCode,
            message: checkedProxy.message,
          };
        }
        nextProxyUrl = checkedProxy.value;
      }

      if (nextProxyMode === 'custom' && !nextProxyUrl) {
        return {
          ok: false,
          errorCode: 'INVALID_PROXY',
          message: '自定义代理模式下必须填写代理地址（支持 http/https/socks5）',
        };
      }

      let nextTimeoutSec = current.requestTimeoutSec;
      const hasSec = hasOwn(partial, 'requestTimeoutSec');
      const hasMs = hasOwn(partial, 'requestTimeoutMs');
      if (hasSec && hasMs) {
        if (partial.requestTimeoutSec === current.requestTimeoutSec && partial.requestTimeoutMs !== current.requestTimeoutMs) {
          nextTimeoutSec = clampInteger(Number(partial.requestTimeoutMs) / 1000, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, current.requestTimeoutSec);
        } else {
          nextTimeoutSec = clampInteger(partial.requestTimeoutSec, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, current.requestTimeoutSec);
        }
      } else if (hasSec) {
        nextTimeoutSec = clampInteger(partial.requestTimeoutSec, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, current.requestTimeoutSec);
      } else if (hasMs) {
        nextTimeoutSec = clampInteger(Number(partial.requestTimeoutMs) / 1000, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, current.requestTimeoutSec);
      }

      const credentialsChanged =
        (hasOwn(partial, 'baseUrl') && nextBaseUrl !== current.baseUrl) ||
        (hasOwn(partial, 'apiToken') && stripControlChars(partial.apiToken ?? '', 512) !== current.apiToken);
      const explicitTokenScope = hasOwn(partial, 'tokenScope') || hasOwn(partial, 'tokenMeta');

      const merged = normalizeConfigRecord({
        ...current,
        ...partial,
        baseUrl: nextBaseUrl,
        proxyMode: nextProxyMode,
        proxyUrl: nextProxyUrl,
        requestTimeoutSec: nextTimeoutSec,
        requestTimeoutMs: nextTimeoutSec * 1000,
        ...(credentialsChanged && !explicitTokenScope ? { tokenScope: 'unknown', tokenMeta: null } : {}),
      });

      try {
        writeJsonAtomic(getConfigPath(), merged, 0o600);
        if (credentialsChanged && !explicitTokenScope) {
          lastTokenMeta = null;
          lastTokenFingerprint = '';
        } else if (merged.tokenMeta) {
          lastTokenMeta = merged.tokenMeta;
          lastTokenFingerprint = `${merged.baseUrl}\0${merged.apiToken}`;
        }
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

    let lastTokenMeta = null;
    let lastTokenFingerprint = '';

    function persistTokenMetaIfChanged(nextMeta, targetBaseUrl, targetToken) {
      if (!nextMeta) return;
      const fingerprint = `${targetBaseUrl}\0${targetToken}`;
      lastTokenMeta = nextMeta;
      lastTokenFingerprint = fingerprint;

      const current = loadConfig();
      if (!current.baseUrl || !current.apiToken) return;
      if (current.baseUrl !== targetBaseUrl || current.apiToken !== targetToken) return;

      const prevMeta = current.tokenMeta || null;
      const changed =
        current.tokenScope !== nextMeta.scope ||
        !prevMeta ||
        prevMeta.scope !== nextMeta.scope ||
        prevMeta.source !== nextMeta.source ||
        prevMeta.name !== nextMeta.name ||
        prevMeta.expiresAt !== nextMeta.expiresAt;

      if (!changed) return;

      try {
        writeJsonAtomic(
          getConfigPath(),
          {
            ...current,
            tokenScope: nextMeta.scope,
            tokenMeta: nextMeta,
          },
          0o600
        );
      } catch (_) {
        // 权限态落盘失败不阻断当前业务请求
      }
    }

    function observeTokenScopeHeader(scopeHeader, targetBaseUrl, targetToken, persist = true) {
      if (!scopeHeader) return null;
      const fingerprint = `${targetBaseUrl}\0${targetToken}`;
      let nextMeta;
      if (
        lastTokenMeta &&
        lastTokenFingerprint === fingerprint &&
        lastTokenMeta.scope === scopeHeader &&
        lastTokenMeta.source === 'me'
      ) {
        nextMeta = {
          ...lastTokenMeta,
          detectedAt: Date.now(),
        };
      } else {
        nextMeta = buildTokenMeta(scopeHeader, 'header', {
          canRead: true,
          canMutate: scopeHeader === 'full',
          canManageCredentials: false,
          detectedAt: Date.now(),
        });
      }
      if (persist) {
        persistTokenMetaIfChanged(nextMeta, targetBaseUrl, targetToken);
      }
      return nextMeta;
    }

    function applyReadonlyFallback(apiErrorCode, targetBaseUrl, targetToken, persist = true) {
      const code = String(apiErrorCode || '').trim().toLowerCase();
      if (code !== 'insufficient_scope') return null;
      const downgraded = buildTokenMeta('read', 'fallback_403', {
        canRead: true,
        canMutate: false,
        canManageCredentials: false,
        detectedAt: Date.now(),
      });
      if (persist) {
        persistTokenMetaIfChanged(downgraded, targetBaseUrl, targetToken);
      }
      return downgraded;
    }

    let backgroundListener;
    let inFlight;
    let activeFetchController = null;
    let activeTestController = null;
    let generation = 0;

    function clearCache() {
      generation++;
      if (activeFetchController) {
        activeFetchController.cancel('CANCELLED');
        activeFetchController = null;
      }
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

    function fetchSnapshot(options = {}) {
      if (inFlight && !options.force) return inFlight;
      if (activeFetchController) {
        activeFetchController.cancel('CANCELLED');
        activeFetchController = null;
      }
      const controller = createRequestController();
      activeFetchController = controller;
      const version = ++generation;
      const request = requestSnapshot(options, version, controller).finally(() => {
        if (activeFetchController === controller) activeFetchController = null;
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
    function fromRaw(s, ddnsByServerId) {
      const id = String(s.id);
      const meta = s.asset_meta || {};
      const percent = (used, total) => (total > 0 ? (used * 100) / total : null);
      const regionCode = String(s.region || '').trim().toUpperCase();
      const regionAlias = REGION_ALIASES[regionCode] || s.region || '';

      const ddnsObj =
        s.ddns && typeof s.ddns === 'object'
          ? s.ddns
          : (ddnsByServerId ? ddnsByServerId.get(id) : null);
      let ddnsDomainText = '';
      if (ddnsObj) {
        if (Array.isArray(ddnsObj.domains) && ddnsObj.domains.length > 0) {
          ddnsDomainText = ddnsObj.domains.filter(Boolean).join(', ');
        } else if (typeof ddnsObj.domain === 'string' && ddnsObj.domain.trim()) {
          ddnsDomainText = ddnsObj.domain.trim();
        }
      }

      const ipv4 =
        toRealIp(s.ip_v4_address) ||
        toRealIp(s.ipv4) ||
        toRealIp(s.ip_v4) ||
        toRealIp(ddnsObj?.current_ipv4);
      const ipv6 =
        toRealIp(s.ip_v6_address) ||
        toRealIp(s.ipv6) ||
        toRealIp(s.ip_v6) ||
        toRealIp(ddnsObj?.current_ipv6);
      const ip = ipv4 || ipv6;
      const drifted = Boolean(ddnsObj?.ip_drifted ?? ddnsObj?.ipDrifted ?? s.drifted);

      return {
        ...s,
        ...meta,
        id,
        region: regionCode || s.region || '',
        regionAlias,
        group: s.server_group ?? s.group,
        isHidden: [true, 1, '1', 'true'].includes(s.is_hidden ?? s.isHidden),
        isOnline: s.is_online ?? s.isOnline ?? (s.status === 'online'),
        ip,
        ddns: ddnsDomainText,
        drifted,
        sshAlias: meta.ssh_alias,
        network: [ipv4, ipv6, ddnsDomainText, meta.ssh_alias, meta.ssh_host].filter(Boolean).join(' '),
        ramPercent: s.ram_percent ?? percent(s.ram_used, s.ram_total),
        trafficPercent: s.traffic_used_percent,
        daysUntilExpire: s.days_until_expire,
        netIn: s.net_in_speed,
        netOut: s.net_out_speed,
        latency: ['ct', 'cu', 'cm'].map((k, i) =>
          ['电信', '联通', '移动'][i] + ' ' + (s['ping_' + k] ?? '--') + 'ms'
        ).join(' / '),
      };
    }

    function pushRow(s) {
      const pct = (value) => (value == null ? '--' : Math.round(value) + '%');
      const days = s.daysUntilExpire;
      const speed = (value) => (value == null ? '--' : Math.round(value / 1024) + ' KB/s');
      const parts = [
        s.isOnline ? `CPU ${pct(s.cpu)} · RAM ${pct(s.ramPercent)}` : '离线',
        '流量 ' + (s.trafficPercent == null ? s.trafficUsage || '--' : pct(s.trafficPercent)),
        s.ip || s.ddns || s.sshAlias,
        days == null ? '' : days < 0 ? '已过期' : days + '天到期',
      ].filter(Boolean);
      const title = [
        s.group,
        s.region,
        `↑ ${speed(s.netOut)} ↓ ${speed(s.netIn)}`,
        s.ddns && 'DDNS ' + s.ddns,
        s.latency,
        '回车打开卡片详情',
      ].filter(Boolean).join(' · ');
      return {
        icon: 'logo.png',
        _cfsmServerId: s.id,
        title,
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
        return [{
          icon: 'logo.png',
          text: '未配置 CFSM · 回车进入首次配置引导',
          title: '填写面板地址与只读 API Token 后即可秒搜 VPS',
          _cfsmAction: 'open-settings',
        }];
      }
      const snapshot = readForPush(path.join(dir, SNAPSHOT_FILE_NAME));
      if (snapshot?.sourceBaseUrl !== config.baseUrl || !Array.isArray(snapshot.rawServers)) {
        scheduleRefresh();
        return [{
          icon: 'logo.png',
          text: '首次加载 CFSM 节点数据 · 回车打开',
          title: '正在后台拉取节点列表',
          _cfsmAction: 'open-search',
        }];
      }
      if (Date.now() - (snapshot.fetchedAt || 0) >= config.refreshCooldownSec * 1000) scheduleRefresh();
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const rows = [];
      const indexed = Array.isArray(snapshot.searchIndex);

      let ddnsByServerId = null;
      if (!indexed && Array.isArray(snapshot.ddnsItems) && snapshot.ddnsItems.length > 0) {
        ddnsByServerId = new Map();
        for (const item of snapshot.ddnsItems) {
          if (!item || typeof item !== 'object') continue;
          const sid = item.server_id ?? item.serverId;
          if (sid != null && String(sid).trim()) {
            ddnsByServerId.set(String(sid).trim(), item);
          }
        }
      }

      for (const item of indexed ? snapshot.searchIndex : snapshot.rawServers) {
        if (item?.id == null) continue;
        const s = indexed ? item : fromRaw(item, ddnsByServerId);
        if (s.isHidden && !config.showHiddenServers) continue;
        const text = [
          s.id, s.name, s.group, s.region, s.regionAlias, s.tags, s.ip, s.ddns,
          s.provider, s.purpose, s.note, s.sshAlias, s.network, s.pinyinFull, s.pinyinInitials,
        ].join(' ').toLowerCase();
        if (!terms.every((term) => matchesTerm(s, text, term))) continue;
        rows.push(pushRow(s));
        if (rows.length === 6) break;
      }

      if (rows.length === 0) {
        const cleanQuery = String(query || '').trim();
        return [{
          icon: 'logo.png',
          text: cleanQuery
            ? `未找到匹配「${cleanQuery}」的节点 · 回车进入插件查看全部`
            : '暂无可显示的节点 · 回车进入插件查看全部',
          title: '按回车打开 CFSM 完整卡片视图',
          _cfsmAction: 'open-search',
        }];
      }
      return rows;
    }

    function mainPush(action) {
      const code = action && typeof action.code === 'string' ? action.code : '';
      if (code && code !== 'cfsm-quick-search' && code !== 'cfsm-search') {
        results = [];
        return results;
      }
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
      const match = results.find((row) => row.text === option?.text);
      const serverId = option?._cfsmServerId ?? match?._cfsmServerId;
      window.__cfsmPendingMainPushSelection = {
        serverId,
        action: serverId ? 'select-server' : option?._cfsmAction ?? match?._cfsmAction,
        query: lastQuery,
        ts: Date.now(),
      };
      return true;
    }

    let mainPushRegistered = false;
    function ensureMainPush() {
      if (mainPushRegistered) return true;
      const api = host();
      if (!api || typeof api.onMainPush !== 'function') return false;
      try {
        api.onMainPush(mainPush, selectMain);
        mainPushRegistered = true;
        return true;
      } catch (_) {
        return false;
      }
    }

    function consumePendingSelection() {
      if (typeof window === 'undefined') return null;
      const pending = window.__cfsmPendingMainPushSelection;
      delete window.__cfsmPendingMainPushSelection;
      return pending || null;
    }

    async function requestSnapshot(options, version, controller) {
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

      const resolveRoute = createRouteResolver(config.proxyMode, config.proxyUrl, false);
      const timeoutMs = overrideTimeoutMs ?? (config.requestTimeoutSec * 1000);
      const serversUrl = `${baseUrl}/api/v1/servers?${queryParams.toString()}`;
      const serversRes = await performHttpJsonRequest({
        url: serversUrl,
        token: config.apiToken,
        userAgent: config.customUserAgent,
        etag: !force && cached && cached.etag ? cached.etag : '',
        timeoutMs,
        minTimeoutMs,
        resolveRoute,
        controller,
        cancelMessage: '已取消节点刷新',
        extraTlsOptions,
      });

      const observedTokenMeta = observeTokenScopeHeader(
        serversRes.tokenScopeHeader,
        baseUrl,
        config.apiToken,
        true
      );

      if (!serversRes.ok) {
        return {
          ok: false,
          notModified: false,
          snapshot: cached,
          latencyMs: Date.now() - startedAt,
          errorCode: serversRes.errorCode,
          httpStatus: serversRes.status || undefined,
          message: serversRes.message,
          routeLabel: serversRes.routeLabel,
          ...(observedTokenMeta ? { tokenMeta: observedTokenMeta } : {}),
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
          routeLabel: serversRes.routeLabel,
          ...(observedTokenMeta ? { tokenMeta: observedTokenMeta } : {}),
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
      } else if (includeDdnsOpt !== false && !controller.isCancelled()) {
        const ddnsIntervalMs = config.ddnsRefreshIntervalSec * 1000;
        const ddnsStale = !ddnsFetchedAt || (now - ddnsFetchedAt) >= ddnsIntervalMs;
        const shouldFetchDdns = includeDdnsOpt === true || force || ddnsStale;

        if (shouldFetchDdns) {
          const ddnsRes = await performHttpJsonRequest({
            url: `${baseUrl}/api/v1/ddns`,
            token: config.apiToken,
            userAgent: config.customUserAgent,
            etag: '',
            timeoutMs,
            minTimeoutMs,
            resolveRoute,
            controller,
            cancelMessage: '已取消 DDNS 刷新',
            extraTlsOptions,
          });
          if (ddnsRes.ok && ddnsRes.body) {
            const extracted = extractDdnsItems(ddnsRes.body);
            ddnsItems = extracted.items;
            ddnsGlobalEnabled = extracted.globalEnabled;
            ddnsFetchedAt = now;
          } else if (ddnsRes.errorCode !== 'CANCELLED') {
            warnings.push(`DDNS 状态刷新失败，已保留本地缓存：${ddnsRes.message || '未知错误'}`);
          }
        }
      }

      if (controller.isCancelled()) {
        return {
          ok: false,
          notModified: false,
          snapshot: cached,
          latencyMs: Date.now() - startedAt,
          errorCode: 'CANCELLED',
          message: '已取消节点刷新',
          routeLabel: serversRes.routeLabel,
          warnings: [],
        };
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
        routeLabel: serversRes.routeLabel,
        ...(observedTokenMeta ? { tokenMeta: observedTokenMeta } : {}),
        warnings,
      };
    }

    function resolveCandidateRequestContext(input) {
      const current = loadConfig();
      const src = input && typeof input === 'object' ? input : {};
      const rawUrl = hasOwn(src, 'baseUrl') && src.baseUrl !== undefined
        ? stripControlChars(src.baseUrl, 512)
        : current.baseUrl;
      const token = hasOwn(src, 'apiToken') && src.apiToken !== undefined
        ? stripControlChars(src.apiToken, 512)
        : current.apiToken;

      if (!rawUrl || !token) {
        return {
          ok: false,
          code: 'CONFIG_MISSING',
          message: '请先配置面板地址与 API Token',
        };
      }

      const urlCheck = validateBaseUrl(rawUrl);
      if (!urlCheck.ok || !urlCheck.value) {
        return {
          ok: false,
          code: 'INVALID_URL',
          message: urlCheck.message || '面板地址格式无效',
        };
      }

      const proxyMode = hasOwn(src, 'proxyMode') && src.proxyMode !== undefined
        ? src.proxyMode
        : current.proxyMode;
      if (!ALLOWED_PROXY_MODES.has(proxyMode)) {
        return {
          ok: false,
          code: 'INVALID_CONFIG',
          message: '代理模式仅支持 system、direct 或 custom',
        };
      }

      const rawProxyUrl = hasOwn(src, 'proxyUrl') && src.proxyUrl !== undefined
        ? src.proxyUrl
        : current.proxyUrl;
      const proxyCheck = validateProxyUrl(rawProxyUrl);
      if (!proxyCheck.ok) {
        return {
          ok: false,
          code: proxyCheck.errorCode || 'INVALID_PROXY',
          message: proxyCheck.message || '代理地址格式无效',
        };
      }
      if (proxyMode === 'custom' && !proxyCheck.value) {
        return {
          ok: false,
          code: 'INVALID_PROXY',
          message: '自定义代理模式下必须填写代理地址（支持 http/https/socks5）',
        };
      }

      const userAgent =
        hasOwn(src, 'customUserAgent') && src.customUserAgent !== undefined
          ? (stripControlChars(src.customUserAgent, 160) || DEFAULT_USER_AGENT)
          : (current.customUserAgent || DEFAULT_USER_AGENT);

      let timeoutMs;
      if (overrideTimeoutMs !== undefined) {
        timeoutMs = overrideTimeoutMs;
      } else if (
        hasOwn(src, 'requestTimeoutSec') &&
        src.requestTimeoutSec !== undefined &&
        src.requestTimeoutSec !== null &&
        src.requestTimeoutSec !== ''
      ) {
        timeoutMs = clampInteger(src.requestTimeoutSec, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, DEFAULT_TIMEOUT_SEC) * 1000;
      } else if (
        hasOwn(src, 'requestTimeoutMs') &&
        src.requestTimeoutMs !== undefined &&
        src.requestTimeoutMs !== null &&
        src.requestTimeoutMs !== ''
      ) {
        timeoutMs = clampInteger(src.requestTimeoutMs, minTimeoutMs, MAX_TIMEOUT_SEC * 1000, DEFAULT_CONFIG.requestTimeoutMs);
      } else {
        timeoutMs = current.requestTimeoutSec * 1000;
      }

      return {
        ok: true,
        baseUrl: urlCheck.value,
        token,
        userAgent,
        proxyMode,
        proxyUrl: proxyCheck.value,
        timeoutMs,
      };
    }

    async function probeTokenMetaInternal({
      baseUrl,
      token,
      userAgent,
      timeoutMs,
      resolveRoute,
      controller,
      headerScopeHint = null,
      persistIfMatchesSaved = true,
    }) {
      const startedAt = Date.now();
      const meRes = await performHttpJsonRequest({
        url: `${baseUrl}/api/v1/me`,
        method: 'GET',
        token,
        userAgent,
        timeoutMs,
        minTimeoutMs,
        resolveRoute,
        controller,
        cancelMessage: '已取消权限探测',
        extraTlsOptions,
      });

      const effectiveHeaderScope = meRes.tokenScopeHeader || headerScopeHint || null;

      if (meRes.ok) {
        const parsedMe = extractMeTokenMeta(meRes.body, effectiveHeaderScope);
        if (parsedMe) {
          if (persistIfMatchesSaved) {
            persistTokenMetaIfChanged(parsedMe, baseUrl, token);
          }
          return {
            ok: true,
            data: parsedMe,
            httpStatus: meRes.status,
            latencyMs: Date.now() - startedAt,
            routeLabel: meRes.routeLabel,
            tokenMeta: parsedMe,
          };
        }
      }

      if (
        !meRes.ok &&
        (meRes.errorCode === 'AUTH_FAILED' ||
          meRes.errorCode === 'WAF_BLOCKED' ||
          meRes.errorCode === 'TIMEOUT' ||
          meRes.errorCode === 'CANCELLED' ||
          meRes.errorCode === 'NETWORK_ERROR')
      ) {
        if (headerScopeHint && meRes.errorCode !== 'CANCELLED') {
          const fromHeader = buildTokenMeta(headerScopeHint, 'header', {
            canRead: true,
            canMutate: headerScopeHint === 'full',
            canManageCredentials: false,
          });
          if (persistIfMatchesSaved) {
            persistTokenMetaIfChanged(fromHeader, baseUrl, token);
          }
          return {
            ok: true,
            data: fromHeader,
            httpStatus: meRes.status || undefined,
            latencyMs: Date.now() - startedAt,
            routeLabel: meRes.routeLabel,
            tokenMeta: fromHeader,
          };
        }
        return {
          ok: false,
          code: meRes.errorCode,
          errorCode: meRes.errorCode,
          httpStatus: meRes.status || undefined,
          message: meRes.message,
          latencyMs: Date.now() - startedAt,
          routeLabel: meRes.routeLabel,
        };
      }

      // 已有响应头 X-CFSM-Token-Scope 时，/api/v1/me 404/不可用直接以响应头为准，绝不再打 /mcp
      if (effectiveHeaderScope) {
        const fromHeader = buildTokenMeta(effectiveHeaderScope, 'header', {
          canRead: true,
          canMutate: effectiveHeaderScope === 'full',
          canManageCredentials: false,
        });
        if (persistIfMatchesSaved) {
          persistTokenMetaIfChanged(fromHeader, baseUrl, token);
        }
        return {
          ok: true,
          data: fromHeader,
          httpStatus: meRes.status || undefined,
          latencyMs: Date.now() - startedAt,
          routeLabel: meRes.routeLabel,
          tokenMeta: fromHeader,
        };
      }

      // 旧版 CFSM 无 /api/v1/me 且无响应头：降级发一次零副作用 POST /mcp tools/list
      if (meRes.status === 404 || meRes.ok) {
        const mcpRes = await performHttpJsonRequest({
          url: `${baseUrl}/mcp`,
          method: 'POST',
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
          token,
          userAgent,
          timeoutMs,
          minTimeoutMs,
          resolveRoute,
          controller,
          cancelMessage: '已取消权限探测',
          extraTlsOptions,
        });

        if (mcpRes.errorCode === 'CANCELLED') {
          return {
            ok: false,
            code: 'CANCELLED',
            errorCode: 'CANCELLED',
            message: mcpRes.message,
            latencyMs: Date.now() - startedAt,
            routeLabel: mcpRes.routeLabel,
          };
        }

        if (mcpRes.ok) {
          const mcpMeta = extractMcpTokenMeta(mcpRes.body);
          if (mcpMeta) {
            if (persistIfMatchesSaved) {
              persistTokenMetaIfChanged(mcpMeta, baseUrl, token);
            }
            return {
              ok: true,
              data: mcpMeta,
              httpStatus: mcpRes.status,
              latencyMs: Date.now() - startedAt,
              routeLabel: mcpRes.routeLabel,
              tokenMeta: mcpMeta,
            };
          }
        }
      }

      const unknownMeta = buildTokenMeta('unknown', 'unknown', {
        canRead: true,
        canMutate: false,
        canManageCredentials: false,
      });
      if (persistIfMatchesSaved) {
        persistTokenMetaIfChanged(unknownMeta, baseUrl, token);
      }
      return {
        ok: true,
        data: unknownMeta,
        httpStatus: meRes.status || undefined,
        latencyMs: Date.now() - startedAt,
        routeLabel: meRes.routeLabel,
        tokenMeta: unknownMeta,
      };
    }

    async function probeTokenMeta(input) {
      const ctx = resolveCandidateRequestContext(input);
      if (!ctx.ok) {
        return {
          ok: false,
          code: ctx.code,
          errorCode: ctx.code,
          message: ctx.message,
        };
      }
      const resolveRoute = createRouteResolver(ctx.proxyMode, ctx.proxyUrl, false);
      return probeTokenMetaInternal({
        baseUrl: ctx.baseUrl,
        token: ctx.token,
        userAgent: ctx.userAgent,
        timeoutMs: ctx.timeoutMs,
        resolveRoute,
        controller: null,
        headerScopeHint: null,
        persistIfMatchesSaved: true,
      });
    }

    async function executeAuthedApiCall({ method, pathSuffix, body, cancelMessage }) {
      const ctx = resolveCandidateRequestContext(null);
      if (!ctx.ok) {
        return {
          ok: false,
          code: ctx.code,
          errorCode: ctx.code,
          message: ctx.message,
        };
      }

      const resolveRoute = createRouteResolver(ctx.proxyMode, ctx.proxyUrl, false);
      const res = await performHttpJsonRequest({
        url: `${ctx.baseUrl}${pathSuffix}`,
        method,
        body,
        token: ctx.token,
        userAgent: ctx.userAgent,
        timeoutMs: ctx.timeoutMs,
        minTimeoutMs,
        resolveRoute,
        cancelMessage: cancelMessage || '已取消请求',
        extraTlsOptions,
      });

      let tokenMeta = observeTokenScopeHeader(res.tokenScopeHeader, ctx.baseUrl, ctx.token, true);

      if (!res.ok) {
        if (res.errorCode === 'FORBIDDEN_READONLY') {
          const downgraded = applyReadonlyFallback(res.apiErrorCode, ctx.baseUrl, ctx.token, true);
          if (downgraded) tokenMeta = downgraded;
        }
        return {
          ok: false,
          code: res.errorCode || 'HTTP_ERROR',
          errorCode: res.errorCode || 'HTTP_ERROR',
          httpStatus: res.status || undefined,
          message: res.message || '请求失败',
          latencyMs: res.elapsedMs,
          routeLabel: res.routeLabel,
          ...(tokenMeta ? { tokenMeta } : {}),
        };
      }

      return {
        ok: true,
        status: res.status,
        body: res.body,
        latencyMs: res.elapsedMs,
        routeLabel: res.routeLabel,
        tokenMeta,
      };
    }

    function validationFailure(message) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        errorCode: 'VALIDATION_ERROR',
        message,
      };
    }

    async function getServerDetail(serverId) {
      const cleanId = stripControlChars(serverId ?? '', 128);
      if (!cleanId) return validationFailure('节点 ID 不能为空');

      const res = await executeAuthedApiCall({
        method: 'GET',
        pathSuffix: `/api/v1/servers/${encodeURIComponent(cleanId)}?include_ddns=true`,
        cancelMessage: '已取消获取节点详情',
      });
      if (!res.ok) return res;

      const root = res.body && typeof res.body.data === 'object' && res.body.data !== null
        ? res.body.data
        : res.body;
      const serverObj = root && typeof root.server === 'object' && root.server !== null
        ? root.server
        : (root && typeof root === 'object' ? root : {});
      const assetMeta =
        (root && typeof root.asset_meta === 'object' ? root.asset_meta : null) ||
        (serverObj && typeof serverObj.asset_meta === 'object' ? serverObj.asset_meta : null);
      const probeHealth =
        (root && typeof root.probe_health === 'object' ? root.probe_health : null) ||
        (serverObj && typeof serverObj.probe_health === 'object' ? serverObj.probe_health : null);
      const inlineDdns =
        (root && root.ddns && typeof root.ddns === 'object' ? root.ddns : null) ||
        (serverObj && serverObj.ddns && typeof serverObj.ddns === 'object' ? serverObj.ddns : null);

      let ddns = inlineDdns;
      let ddnsSource = inlineDdns ? 'server_detail' : 'none';
      if (!ddns) {
        const fallbackDdns = findSnapshotDdnsForServer(loadSnapshot(), cleanId);
        if (fallbackDdns) {
          ddns = fallbackDdns;
          ddnsSource = 'snapshot_fallback';
        }
      }

      return {
        ok: true,
        data: {
          server: serverObj,
          asset_meta: assetMeta || null,
          ddns: ddns || null,
          probe_health: probeHealth || null,
          ddnsSource,
        },
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function createServer(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return validationFailure('新增节点参数必须是对象');
      }
      const cleanName = stripControlChars(payload.name ?? '', 100);
      if (!cleanName) {
        return validationFailure('节点名称不能为空');
      }

      const body = {
        ...payload,
        name: cleanName,
        include_install_command: payload.include_install_command !== false,
      };
      const res = await executeAuthedApiCall({
        method: 'POST',
        pathSuffix: '/api/v1/servers',
        body,
        cancelMessage: '已取消新增节点',
      });
      if (!res.ok) return res;

      const root = res.body && typeof res.body.data === 'object' && res.body.data !== null
        ? res.body.data
        : res.body;
      const serverObj = root && typeof root.server === 'object' && root.server !== null
        ? root.server
        : (root && typeof root === 'object' ? root : {});
      const rawInstallCmd = root ? (root.install_command ?? root.installCommand ?? null) : null;
      const fallbackOs = payload.install_options?.target_os || 'linux';
      const installCommand = extractAgentCommandResult(rawInstallCmd, 'install', fallbackOs);

      return {
        ok: true,
        data: {
          server: serverObj,
          installCommand,
        },
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function updateServer(serverId, patch) {
      const cleanId = stripControlChars(serverId ?? '', 128);
      if (!cleanId) return validationFailure('节点 ID 不能为空');
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) {
        return validationFailure('编辑字段不能为空');
      }

      const res = await executeAuthedApiCall({
        method: 'PATCH',
        pathSuffix: `/api/v1/servers/${encodeURIComponent(cleanId)}`,
        body: patch,
        cancelMessage: '已取消保存节点修改',
      });
      if (!res.ok) return res;

      const root = res.body && typeof res.body.data === 'object' && res.body.data !== null
        ? res.body.data
        : res.body;
      const serverObj = root && typeof root.server === 'object' && root.server !== null
        ? root.server
        : (root && typeof root === 'object' ? root : {});

      return {
        ok: true,
        data: { server: serverObj },
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function deleteServer(serverId, confirm) {
      if (confirm !== true) {
        return validationFailure('删除节点必须显式确认（confirm === true）');
      }
      const cleanId = stripControlChars(serverId ?? '', 128);
      if (!cleanId) return validationFailure('节点 ID 不能为空');

      const res = await executeAuthedApiCall({
        method: 'DELETE',
        pathSuffix: `/api/v1/servers/${encodeURIComponent(cleanId)}?confirm=true`,
        cancelMessage: '已取消删除节点',
      });
      if (!res.ok) return res;

      return {
        ok: true,
        data: { deletedId: cleanId },
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function reorderServers(orderedIds) {
      if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
        return validationFailure('排序节点 ID 列表不能为空');
      }
      const cleanIds = [];
      const seen = new Set();
      for (const rawId of orderedIds) {
        const cleanId = stripControlChars(rawId ?? '', 128);
        if (!cleanId) return validationFailure('排序列表中存在空节点 ID');
        if (!seen.has(cleanId)) {
          seen.add(cleanId);
          cleanIds.push(cleanId);
        }
      }

      const res = await executeAuthedApiCall({
        method: 'PUT',
        pathSuffix: '/api/v1/servers/order',
        body: { ids: cleanIds },
        cancelMessage: '已取消保存节点排序',
      });
      if (!res.ok) return res;

      return {
        ok: true,
        data: { orderedIds: cleanIds },
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function getAgentCommand(serverId, options) {
      const cleanId = stripControlChars(serverId ?? '', 128);
      if (!cleanId) return validationFailure('节点 ID 不能为空');
      if (!options || typeof options !== 'object') {
        return validationFailure('探针命令参数不能为空');
      }
      const mode = String(options.mode || '').trim();
      const targetOs = String(options.target_os || '').trim();
      if (!ALLOWED_AGENT_MODES.has(mode)) {
        return validationFailure('探针命令 mode 仅支持 install 或 uninstall');
      }
      if (!ALLOWED_TARGET_OS.has(targetOs)) {
        return validationFailure('目标系统 target_os 仅支持 linux、docker、windows 或 mac');
      }

      const res = await executeAuthedApiCall({
        method: 'POST',
        pathSuffix: `/api/v1/servers/${encodeURIComponent(cleanId)}/agent-command`,
        body: { ...options, mode, target_os: targetOs },
        cancelMessage: '已取消生成探针命令',
      });
      if (!res.ok) return res;

      const cmd = extractAgentCommandResult(res.body, mode, targetOs);
      if (!cmd) {
        return {
          ok: false,
          code: 'HTTP_ERROR',
          errorCode: 'HTTP_ERROR',
          httpStatus: res.status,
          message: '服务端未返回有效的探针命令',
          latencyMs: res.latencyMs,
          routeLabel: res.routeLabel,
        };
      }

      return {
        ok: true,
        data: cmd,
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function getAutoDiscoveryCommand(options) {
      if (!options || typeof options !== 'object') {
        return validationFailure('自动发现命令参数不能为空');
      }
      const targetOs = String(options.target_os || '').trim();
      if (!ALLOWED_TARGET_OS.has(targetOs)) {
        return validationFailure('目标系统 target_os 仅支持 linux、docker、windows 或 mac');
      }

      const res = await executeAuthedApiCall({
        method: 'POST',
        pathSuffix: '/api/v1/agent-command/auto-discovery',
        body: { ...options, target_os: targetOs },
        cancelMessage: '已取消生成自动发现命令',
      });
      if (!res.ok) return res;

      const cmd = extractAgentCommandResult(res.body, 'install', targetOs);
      if (!cmd) {
        return {
          ok: false,
          code: 'HTTP_ERROR',
          errorCode: 'HTTP_ERROR',
          httpStatus: res.status,
          message: '服务端未返回有效的自动发现命令',
          latencyMs: res.latencyMs,
          routeLabel: res.routeLabel,
        };
      }

      return {
        ok: true,
        data: cmd,
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function updateServerDdns(serverId, payload) {
      const cleanId = stripControlChars(serverId ?? '', 128);
      if (!cleanId) return validationFailure('节点 ID 不能为空');
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return validationFailure('DDNS 配置参数必须是对象');
      }

      const enabled = Boolean(payload.enabled);
      const domains = Array.isArray(payload.domains)
        ? payload.domains.map((d) => stripControlChars(d, 253).toLowerCase()).filter(Boolean)
        : [];
      if (domains.length > 20) {
        return validationFailure('单机最多支持绑定 20 个 DDNS 域名');
      }
      if (enabled && domains.length === 0) {
        return validationFailure('启用 DDNS 时至少需要 1 个有效域名');
      }
      const recordTypes = String(payload.record_types || 'both').trim();
      if (!ALLOWED_DDNS_RECORD_TYPES.has(recordTypes)) {
        return validationFailure('DDNS 记录类型仅支持 A、AAAA 或 both');
      }
      const proxied = Boolean(payload.proxied);
      const ttl = proxied ? 1 : Number(payload.ttl ?? 1);
      if (!proxied && (!Number.isInteger(ttl) || (ttl !== 1 && (ttl < 60 || ttl > 86400)))) {
        return validationFailure('TTL 必须为 1（自动）或 60..86400 之间的整数');
      }

      const body = {
        enabled,
        domains,
        domain: domains.join(','),
        record_types: recordTypes,
        proxied,
        ttl,
        ...(payload.zone_id ? { zone_id: stripControlChars(payload.zone_id, 64) } : {}),
      };

      const res = await executeAuthedApiCall({
        method: 'PUT',
        pathSuffix: `/api/v1/servers/${encodeURIComponent(cleanId)}/ddns`,
        body,
        cancelMessage: '已取消保存 DDNS 配置',
      });
      if (!res.ok) return res;

      const root = res.body && typeof res.body.data === 'object' && res.body.data !== null
        ? res.body.data
        : res.body;
      const ddnsObj = root && typeof root.ddns === 'object' && root.ddns !== null
        ? root.ddns
        : (root && typeof root === 'object' ? root : body);

      return {
        ok: true,
        data: { ddns: ddnsObj },
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    async function syncDdns(payload) {
      const src = payload && typeof payload === 'object' ? payload : {};
      const body = {};
      if (src.serverId !== undefined && src.serverId !== null && String(src.serverId).trim()) {
        body.server_id = stripControlChars(src.serverId, 128);
      }
      if (src.force !== undefined) {
        body.force = Boolean(src.force);
      }

      const res = await executeAuthedApiCall({
        method: 'POST',
        pathSuffix: '/api/v1/ddns/sync',
        body,
        cancelMessage: '已取消 DDNS 同步',
      });
      if (!res.ok) return res;

      return {
        ok: true,
        data: extractDdnsSyncResult(res.body),
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        routeLabel: res.routeLabel,
        ...(res.tokenMeta ? { tokenMeta: res.tokenMeta } : {}),
      };
    }

    function readClipboardText() {
      if (readClipboardOverride) {
        try {
          return String(readClipboardOverride() ?? '').slice(0, MAX_CLIPBOARD_LENGTH);
        } catch (_) {
          return '';
        }
      }
      const fromHost = callHost(host(), 'getClipboardText', null);
      if (typeof fromHost === 'string') {
        return fromHost.slice(0, MAX_CLIPBOARD_LENGTH);
      }
      const execOpts = { shell: false, timeout: CLIPBOARD_EXEC_TIMEOUT_MS, encoding: 'utf8' };
      try {
        if (platformName === 'darwin') {
          return String(execFileSyncFn('pbpaste', [], execOpts) ?? '').slice(0, MAX_CLIPBOARD_LENGTH);
        }
        if (platformName === 'win32') {
          const psArgs = ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard'];
          return String(execFileSyncFn('powershell.exe', psArgs, execOpts) ?? '')
            .replace(/\r?\n$/, '')
            .slice(0, MAX_CLIPBOARD_LENGTH);
        }
        if (platformName === 'linux') {
          const candidates = [
            ['xclip', ['-o', '-selection', 'clipboard']],
            ['xsel', ['-ob']],
            ['wl-paste', ['-n']],
          ];
          for (const [cmd, args] of candidates) {
            try {
              return String(execFileSyncFn(cmd, args, execOpts) ?? '').slice(0, MAX_CLIPBOARD_LENGTH);
            } catch (_) {
              // 依次回退其他 Linux 剪贴板工具
            }
          }
        }
      } catch (_) {
        // 剪贴板不可用时安全返回空字符串
      }
      return '';
    }

    function cancelTestConnection() {
      if (!activeTestController) return false;
      const ctrl = activeTestController;
      activeTestController = null;
      return ctrl.cancel('CANCELLED');
    }

    async function testConnection(candidate) {
      if (activeTestController) {
        activeTestController.cancel('CANCELLED');
        activeTestController = null;
      }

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

      const current = loadConfig();
      const candidateProxyMode = hasOwn(candidate, 'proxyMode') && candidate.proxyMode !== undefined
        ? candidate.proxyMode
        : current.proxyMode;
      if (!ALLOWED_PROXY_MODES.has(candidateProxyMode)) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'INVALID_CONFIG',
          message: '代理模式仅支持 system、direct 或 custom',
        };
      }

      const candidateProxyUrlRaw = hasOwn(candidate, 'proxyUrl') && candidate.proxyUrl !== undefined
        ? candidate.proxyUrl
        : current.proxyUrl;
      const proxyUrlCheck = validateProxyUrl(candidateProxyUrlRaw);
      if (!proxyUrlCheck.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          serverCount: 0,
          onlineCount: 0,
          errorCode: proxyUrlCheck.errorCode,
          message: proxyUrlCheck.message,
        };
      }
      if (candidateProxyMode === 'custom' && !proxyUrlCheck.value) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'INVALID_PROXY',
          message: '自定义代理模式下必须填写代理地址（支持 http/https/socks5）',
        };
      }

      const customUa = stripControlChars(candidate.customUserAgent ?? '', 160) || DEFAULT_USER_AGENT;
      let candidateTimeoutMs;
      if (overrideTimeoutMs !== undefined) {
        candidateTimeoutMs = overrideTimeoutMs;
      } else if (
        hasOwn(candidate, 'requestTimeoutSec') &&
        candidate.requestTimeoutSec !== undefined &&
        candidate.requestTimeoutSec !== null &&
        candidate.requestTimeoutSec !== ''
      ) {
        candidateTimeoutMs = clampInteger(candidate.requestTimeoutSec, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, DEFAULT_TIMEOUT_SEC) * 1000;
      } else if (
        hasOwn(candidate, 'requestTimeoutMs') &&
        candidate.requestTimeoutMs !== undefined &&
        candidate.requestTimeoutMs !== null &&
        candidate.requestTimeoutMs !== ''
      ) {
        candidateTimeoutMs = clampInteger(candidate.requestTimeoutMs, minTimeoutMs, MAX_TIMEOUT_SEC * 1000, DEFAULT_CONFIG.requestTimeoutMs);
      } else {
        candidateTimeoutMs = current.requestTimeoutSec * 1000;
      }

      const controller = createRequestController();
      activeTestController = controller;
      const resolveRoute = createRouteResolver(candidateProxyMode, proxyUrlCheck.value, true);

      try {
        const res = await performHttpJsonRequest({
          url: `${urlCheck.value}/api/v1/servers?compact=true`,
          token,
          userAgent: customUa,
          etag: '',
          timeoutMs: candidateTimeoutMs,
          minTimeoutMs,
          resolveRoute,
          controller,
          cancelMessage: '已取消连接测试',
          extraTlsOptions,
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
            routeLabel: res.routeLabel,
          };
        }

        const parsed = extractServersPayload(res.body);
        const serverCount = parsed.servers.length;
        const onlineCount = parsed.servers.filter((item) => Boolean(item && item.is_online)).length;

        let tokenMeta = null;
        const elapsed = Date.now() - startedAt;
        const remainingTimeout = Math.max(minTimeoutMs, candidateTimeoutMs - elapsed);
        if (!controller.isCancelled()) {
          const probeRes = await probeTokenMetaInternal({
            baseUrl: urlCheck.value,
            token,
            userAgent: customUa,
            timeoutMs: remainingTimeout,
            resolveRoute,
            controller,
            headerScopeHint: res.tokenScopeHeader || null,
            persistIfMatchesSaved: false,
          });
          if (!probeRes.ok && probeRes.code === 'CANCELLED') {
            return {
              ok: false,
              latencyMs: Date.now() - startedAt,
              serverCount: 0,
              onlineCount: 0,
              errorCode: 'CANCELLED',
              message: '已取消连接测试',
              routeLabel: res.routeLabel,
            };
          }
          if (probeRes.ok && probeRes.data) {
            tokenMeta = probeRes.data;
          } else if (res.tokenScopeHeader) {
            tokenMeta = buildTokenMeta(res.tokenScopeHeader, 'header', {
              canRead: true,
              canMutate: res.tokenScopeHeader === 'full',
              canManageCredentials: false,
            });
          } else {
            tokenMeta = buildTokenMeta('unknown', 'unknown', {
              canRead: true,
              canMutate: false,
              canManageCredentials: false,
            });
          }
        }

        return {
          ok: true,
          latencyMs: Date.now() - startedAt,
          serverCount,
          onlineCount,
          errorCode: null,
          message: `连接成功，共发现 ${serverCount} 台服务器（在线 ${onlineCount} 台）`,
          routeLabel: res.routeLabel,
          tokenMeta,
        };
      } finally {
        if (activeTestController === controller) {
          activeTestController = null;
        }
      }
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
      ensureMainPush,
      consumePendingSelection,
      saveSearchCache,
      onBackgroundSnapshot(listener) {
        backgroundListener = listener;
        return () => { backgroundListener = undefined; };
      },
      getPlatform,
      getSystemProxyInfo,
      loadConfig,
      saveConfig,
      clearCache,
      loadSnapshot,
      fetchSnapshot,
      testConnection,
      cancelTestConnection,
      copyText,
      readClipboardText,
      openExternal,
      openSshTerminal,
      probeTokenMeta,
      getServerDetail,
      createServer,
      updateServer,
      deleteServer,
      reorderServers,
      getAgentCommand,
      getAutoDiscoveryCommand,
      updateServerDdns,
      syncDdns,
    });
    return { bridge, mainPush, selectMain };
  }

  if (typeof window !== 'undefined') {
    const runtime = createRuntime();
    window.cfsmBridge = runtime.bridge;
    if (!runtime.bridge.ensureMainPush()) {
      const retryRegister = () => {
        runtime.bridge.ensureMainPush();
      };
      const addWinListener = window.addEventListener;
      if (typeof addWinListener === 'function') {
        addWinListener.call(window, 'DOMContentLoaded', retryRegister, { once: true });
      }
      const winDoc = window.document;
      if (winDoc && typeof winDoc.addEventListener === 'function') {
        winDoc.addEventListener('DOMContentLoaded', retryRegister, { once: true });
      }
    }
  }
  if (typeof window === 'undefined' && typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_CONFIG,
      DEFAULT_USER_AGENT,
      REGION_ALIASES,
      validateBaseUrl,
      validateExternalUrl,
      validateProxyUrl,
      validateSshTarget,
      buildSshCommand,
      parseMacScutilProxy,
      parseWindowsRegProxy,
      parseEnvProxy,
      shouldBypassProxy,
      createBridge: (deps) => createRuntime(deps).bridge,
    };
  }
} catch (err) {
  if (typeof window === 'undefined') throw err;
  window.__cfsmPreloadError = String(err?.message || err).slice(0, 500);
}
