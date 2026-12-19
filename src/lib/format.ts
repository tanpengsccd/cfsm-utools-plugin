import type {
  PingLevel,
  ServerCardItem,
  SshTarget,
  ThreeNetProbeSlot,
} from '../types/cfsm';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

const BILLING_CYCLE_LABELS: Record<string, string> = {
  month: '月',
  monthly: '月',
  quarter: '季',
  quarterly: '季',
  half_year: '半年',
  semiannual: '半年',
  year: '年',
  yearly: '年',
  annual: '年',
  two_years: '两年',
  three_years: '三年',
  four_years: '四年',
  five_years: '五年',
};

function trimDecimals(value: number, decimals: number): string {
  return value.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  const numeric = Number(bytes);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0 B';
  const k = 1024;
  const idx = Math.min(BYTE_UNITS.length - 1, Math.floor(Math.log(numeric) / Math.log(k)));
  const scaled = numeric / Math.pow(k, idx);
  const effectiveDecimals = idx === 0 ? 0 : decimals;
  return `${trimDecimals(scaled, effectiveDecimals)} ${BYTE_UNITS[idx]}`;
}

export function formatMb(mb: number | null | undefined, decimals = 1): string {
  const numeric = Number(mb);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0 B';
  return formatBytes(numeric * 1024 * 1024, decimals);
}

export function formatSpeed(bytesPerSec: number | null | undefined, decimals = 1): string {
  return `${formatBytes(bytesPerSec, decimals)}/s`;
}

export function formatPercent(percent: number | null | undefined, decimals = 1): string {
  if (percent === null || percent === undefined) return '--';
  const numeric = Number(percent);
  if (!Number.isFinite(numeric)) return '--';
  return `${trimDecimals(Math.max(0, numeric), decimals)}%`;
}

export function parseBootTimeToUptimeSec(
  bootTime: string | number | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (bootTime === null || bootTime === undefined || bootTime === '') return null;
  let bootTimeMs: number | null = null;

  if (typeof bootTime === 'number') {
    if (Number.isFinite(bootTime) && bootTime > 0) {
      bootTimeMs = bootTime < 1e12 ? bootTime * 1000 : bootTime;
    }
  } else {
    const trimmed = String(bootTime).trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const ts = Number.parseInt(trimmed, 10);
      if (Number.isFinite(ts) && ts > 0) {
        bootTimeMs = ts < 1e12 ? ts * 1000 : ts;
      }
    } else {
      const parsed = Date.parse(trimmed);
      if (!Number.isNaN(parsed)) {
        bootTimeMs = parsed;
      }
    }
  }

  if (bootTimeMs === null) return null;
  const diffSec = Math.floor((nowMs - bootTimeMs) / 1000);
  return diffSec >= 0 ? diffSec : null;
}

export function formatUptime(
  uptimeSecOrBootTime: number | string | null | undefined,
  nowMs = Date.now(),
): string {
  let totalSec: number | null = null;

  if (typeof uptimeSecOrBootTime === 'number') {
    if (Number.isFinite(uptimeSecOrBootTime) && uptimeSecOrBootTime >= 0) {
      totalSec = Math.floor(uptimeSecOrBootTime);
    }
  } else {
    totalSec = parseBootTimeToUptimeSec(uptimeSecOrBootTime, nowMs);
  }

  if (totalSec === null) return '--';

  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}天`);
  if (hours > 0) parts.push(`${hours}小时`);
  if (minutes > 0 && parts.length < 2) parts.push(`${minutes}分`);
  if (parts.length === 0) parts.push(`${seconds}秒`);

  return parts.join(' ');
}

export function formatRelativeTime(timestampMs: number | null | undefined, nowMs = Date.now()): string {
  const ts = Number(timestampMs);
  if (!Number.isFinite(ts) || ts <= 0) return '从未同步';
  const normalizedMs = ts < 1e11 ? ts * 1000 : ts;
  const diffSec = Math.max(0, Math.floor((nowMs - normalizedMs) / 1000));
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

export interface ExpiryFormatResult {
  text: string;
  level: 'none' | 'normal' | 'warning' | 'danger' | 'expired';
}

export function formatExpiryText(
  daysUntilExpire: number | null | undefined,
  expireDate = '',
  autoRenewal = false,
): ExpiryFormatResult {
  if (daysUntilExpire === null || daysUntilExpire === undefined || !Number.isFinite(daysUntilExpire)) {
    if (expireDate && expireDate.trim()) {
      return { text: expireDate.trim(), level: 'normal' };
    }
    return { text: '未设置到期', level: 'none' };
  }

  const days = Math.trunc(daysUntilExpire);
  const suffix = autoRenewal ? ' · 自动续费' : '';

  if (days < 0) {
    return { text: `已过期 ${Math.abs(days)} 天${suffix}`, level: 'expired' };
  }
  if (days === 0) {
    return { text: `今日到期${suffix}`, level: 'danger' };
  }
  if (days <= 7) {
    return { text: `剩 ${days} 天${suffix}`, level: 'danger' };
  }
  if (days <= 30) {
    return { text: `剩 ${days} 天${suffix}`, level: 'warning' };
  }
  return { text: `剩 ${days} 天${suffix}`, level: 'normal' };
}

export function getPingLevel(
  pingMs: number | null | undefined,
  lossPercent?: number | null,
  timeout = false,
  disabled = false,
): PingLevel {
  if (disabled) return 'disabled';
  if (timeout) return 'timeout';

  const loss = lossPercent !== null && lossPercent !== undefined && Number.isFinite(Number(lossPercent))
    ? Number(lossPercent)
    : null;
  if (loss !== null && loss >= 50) return 'timeout';

  if (pingMs === null || pingMs === undefined || !Number.isFinite(Number(pingMs))) {
    return 'unknown';
  }
  const ping = Number(pingMs);
  if (ping <= 0) return 'timeout';

  if (loss !== null && loss >= 10) return 'poor';
  if (ping <= 80) return 'good';
  if (ping <= 180) return 'fair';
  return 'poor';
}

export function formatPingMs(slot: Pick<ThreeNetProbeSlot, 'pingMs' | 'timeout' | 'disabled'>): string {
  if (slot.disabled) return '停用';
  if (slot.timeout) return '超时';
  if (slot.pingMs === null || !Number.isFinite(slot.pingMs)) return '--';
  return `${Math.round(slot.pingMs)}ms`;
}

export function formatPrice(
  price: string | number | null | undefined,
  currency = '¥',
  billingCycle = 'month',
): string {
  const raw = String(price ?? '').trim();
  if (!raw) return '--';
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  if (num <= 0) return '免费';
  const symbol = currency.trim() || '¥';
  const cycleKey = String(billingCycle || 'month').trim().toLowerCase();
  const cycleLabel = BILLING_CYCLE_LABELS[cycleKey] || cycleKey || '月';
  return `${symbol}${trimDecimals(num, 2)}/${cycleLabel}`;
}

export function resolvePrimaryIp(
  server: Pick<ServerCardItem, 'ipv4' | 'ipv6'>,
  preferredIpVersion: 'v4' | 'v6' = 'v4',
): string {
  if (preferredIpVersion === 'v6') {
    return server.ipv6 || server.ipv4 || '';
  }
  return server.ipv4 || server.ipv6 || '';
}

export function resolveSshTarget(
  server: Pick<ServerCardItem, 'assetMeta' | 'ipv4' | 'ipv6' | 'ddns'>,
  preferredIpVersion: 'v4' | 'v6' = 'v4',
): SshTarget {
  const alias = server.assetMeta.sshAlias.trim();
  const host =
    server.assetMeta.sshHost.trim() ||
    resolvePrimaryIp(server, preferredIpVersion) ||
    server.ddns?.domains[0] ||
    '';
  const user = server.assetMeta.sshUser.trim();
  const port = server.assetMeta.sshPort || 22;

  return {
    alias: alias || undefined,
    host: host || undefined,
    user: user || undefined,
    port,
  };
}

export function formatSshCommand(
  input: Pick<ServerCardItem, 'assetMeta' | 'ipv4' | 'ipv6' | 'ddns'> | SshTarget,
  preferredIpVersion: 'v4' | 'v6' = 'v4',
): string {
  const target: SshTarget = 'assetMeta' in input
    ? resolveSshTarget(input, preferredIpVersion)
    : input;

  const alias = target.alias?.trim() || '';
  if (alias) {
    return `ssh ${alias}`;
  }

  const host = target.host?.trim() || '';
  if (!host) return '';

  const port = Number(target.port);
  const parts = ['ssh'];
  if (Number.isInteger(port) && port > 0 && port <= 65535 && port !== 22) {
    parts.push('-p', String(port));
  }
  const user = target.user?.trim() || '';
  parts.push(user ? `${user}@${host}` : host);
  return parts.join(' ');
}

export function resolveServerPanelUrl(
  server: Pick<ServerCardItem, 'id' | 'assetMeta'>,
  baseUrl = '',
): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (cleanBase) {
    return `${cleanBase}/server/${encodeURIComponent(server.id)}`;
  }
  return server.assetMeta.panelUrl || '';
}

export function resolveProviderPanelUrl(
  server: Pick<ServerCardItem, 'assetMeta'>,
): string {
  return server.assetMeta.panelUrl || server.assetMeta.renewalUrl || '';
}

export interface TokenApplyUrlOptions {
  scope?: 'read' | 'full';
  name?: string;
  apiIndex?: number;
}

export type AdminDeepLinkKey =
  | 'security'
  | 'api_tokens'
  | 'cloudflare'
  | 'notifications'
  | 'audit'
  | 'display'
  | 'ping'
  | 'database'
  | 'themeStore'
  | 'editServer';

export type AdminDeepLinkTarget =
  | AdminDeepLinkKey
  | {
      target: AdminDeepLinkKey;
      serverId?: string;
      apiIndex?: number;
    };

export interface AdminDeepLinkOptions {
  serverId?: string;
  apiIndex?: number;
}

function normalizePanelAdminOriginPath(panelUrl: string): string {
  const value = String(panelUrl ?? '').trim();
  if (!/^https?:\/\/[^/\s]/i.test(value) || /[\\\u0000-\u001f]/.test(value) || value.length > 512) {
    return '';
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.username || url.password || !url.hostname) return '';
    const cleanPath = url.pathname
      .replace(/\/+$/, '')
      .replace(/\/admin(?:\/.*)?$/i, '');
    return `${url.origin}${cleanPath}`;
  } catch {
    return '';
  }
}

function formatApiIndexSuffix(apiIndex?: number): string {
  if (apiIndex === undefined || apiIndex === null) return '';
  if (!Number.isInteger(apiIndex) || apiIndex < 0) return '';
  return `&apiIndex=${apiIndex}`;
}

export function buildTokenApplyUrl(
  baseUrl: string,
  options?: TokenApplyUrlOptions,
): string {
  const originPath = normalizePanelAdminOriginPath(baseUrl);
  if (!originPath) return '';
  const scope = options?.scope === 'full' ? 'full' : 'read';
  const defaultName = scope === 'full' ? 'uTools CFSM Write' : 'uTools CFSM';
  const cleanName = String(options?.name ?? defaultName)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 64) || defaultName;
  return `${originPath}/admin?tab=api_tokens&action=create_token&scope=${scope}&name=${encodeURIComponent(cleanName)}${formatApiIndexSuffix(options?.apiIndex)}`;
}

/**
 * 生成严格对齐 CFSM / emerald-light 路由规范的 L3 Web 管理端深链。
 * 绝不使用无效参数 tab=alerts 或 tab=audit。
 */
export function buildAdminDeepLink(
  panelUrl: string,
  target: AdminDeepLinkTarget,
  options?: AdminDeepLinkOptions,
): string {
  const originPath = normalizePanelAdminOriginPath(panelUrl);
  if (!originPath) return '';

  const key: AdminDeepLinkKey = typeof target === 'string' ? target : target.target;
  const serverId = typeof target === 'string' ? options?.serverId : (target.serverId ?? options?.serverId);
  const apiIndex = typeof target === 'string' ? options?.apiIndex : (target.apiIndex ?? options?.apiIndex);
  const suffix = formatApiIndexSuffix(apiIndex);

  switch (key) {
    case 'security':
      return `${originPath}/admin?tab=settings&section=security${suffix}`;
    case 'api_tokens':
      return `${originPath}/admin?tab=api_tokens${suffix}`;
    case 'cloudflare':
      return `${originPath}/admin?tab=settings&section=cloudflare${suffix}`;
    case 'notifications':
      return `${originPath}/admin?tab=settings&section=notifications${suffix}`;
    case 'audit':
      return `${originPath}/admin?tab=apiMcp${suffix}`;
    case 'display':
      return `${originPath}/admin?tab=settings&section=display${suffix}`;
    case 'ping':
      return `${originPath}/admin?tab=settings&section=ping${suffix}`;
    case 'database':
      return `${originPath}/admin?tab=database${suffix}`;
    case 'themeStore':
      return `${originPath}/admin?tab=themeStore${suffix}`;
    case 'editServer': {
      const cleanId = String(serverId ?? '').trim();
      if (!cleanId) return '';
      return `${originPath}/admin?edit=${encodeURIComponent(cleanId)}${suffix}`;
    }
    default:
      return '';
  }
}
