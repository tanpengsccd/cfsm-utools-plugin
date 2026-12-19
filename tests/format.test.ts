import { describe, expect, it } from 'vitest';
import {
  buildAdminDeepLink,
  buildTokenApplyUrl,
  formatBytes,
  formatExpiryText,
  formatMb,
  formatPercent,
  formatPingMs,
  formatPrice,
  formatRelativeTime,
  formatSpeed,
  formatSshCommand,
  formatUptime,
  getPingLevel,
} from '../src/lib/format';

describe('src/lib/format', () => {
  it('formats bytes, MiB, speed, and percentages', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1 GB');
    expect(formatMb(4096)).toBe('4 GB');
    expect(formatSpeed(2 * 1024 * 1024)).toBe('2 MB/s');
    expect(formatPercent(42.56, 1)).toBe('42.6%');
    expect(formatPercent(null)).toBe('--');
  });

  it('formats uptime and relative sync timestamps', () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    expect(formatUptime(3 * 86400 + 5 * 3600 + 120)).toBe('3天 5小时');
    expect(formatUptime(7500)).toBe('2小时 5分');
    expect(formatUptime(42)).toBe('42秒');
    expect(formatUptime(String(Math.floor((now - 86_400_000) / 1000)), now)).toBe('1天');
    expect(formatUptime('')).toBe('--');

    expect(formatRelativeTime(now - 5_000, now)).toBe('刚刚');
    expect(formatRelativeTime(now - 45_000, now)).toBe('45 秒前');
    expect(formatRelativeTime(now - 180_000, now)).toBe('3 分钟前');
    expect(formatRelativeTime(0, now)).toBe('从未同步');
  });

  it('formats expiry status, ping coloring levels, prices, and SSH commands', () => {
    expect(formatExpiryText(-2)).toEqual({ text: '已过期 2 天', level: 'expired' });
    expect(formatExpiryText(0)).toEqual({ text: '今日到期', level: 'danger' });
    expect(formatExpiryText(5, '', true)).toEqual({ text: '剩 5 天 · 自动续费', level: 'danger' });
    expect(formatExpiryText(20)).toEqual({ text: '剩 20 天', level: 'warning' });
    expect(formatExpiryText(90)).toEqual({ text: '剩 90 天', level: 'normal' });
    expect(formatExpiryText(null)).toEqual({ text: '未设置到期', level: 'none' });

    expect(getPingLevel(35, 0)).toBe('good');
    expect(getPingLevel(120, 0)).toBe('fair');
    expect(getPingLevel(210, 0)).toBe('poor');
    expect(getPingLevel(40, 15)).toBe('poor');
    expect(getPingLevel(0, 100, true)).toBe('timeout');
    expect(getPingLevel(null, null, false, true)).toBe('disabled');

    expect(formatPingMs({ pingMs: 32.4, timeout: false, disabled: false })).toBe('32ms');
    expect(formatPingMs({ pingMs: null, timeout: true, disabled: false })).toBe('超时');
    expect(formatPingMs({ pingMs: null, timeout: false, disabled: true })).toBe('停用');

    expect(formatPrice('29.9', '$', 'quarter')).toBe('$29.9/季');
    expect(formatPrice('0', '$', 'month')).toBe('免费');
    expect(formatPrice('', '¥', 'month')).toBe('--');

    expect(formatSshCommand({ alias: 'hk-cn2', host: '192.0.2.11', port: 2222, user: 'root' })).toBe('ssh hk-cn2');
    expect(formatSshCommand({ host: '192.0.2.11', port: 2222, user: 'ops' })).toBe('ssh -p 2222 ops@192.0.2.11');
    expect(formatSshCommand({ host: '192.0.2.11', port: 22 })).toBe('ssh 192.0.2.11');
    expect(formatSshCommand({})).toBe('');
  });
});

it('builds read-only token links under the normalized panel path', () => {
  for (const protocol of ['http', 'https']) {
    expect(buildTokenApplyUrl(protocol + '://example.com/panel///')).toBe(
      protocol + '://example.com/panel/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
    );
  }
  expect(buildTokenApplyUrl('https://panel.example.com/admin/')).toBe(
    'https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
  );
  expect(buildTokenApplyUrl('https://panel.example.com/admin')).toBe(
    'https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
  );
  expect(buildTokenApplyUrl('https://panel.example.com/admin/tokens?tab=api_tokens#top')).toBe(
    'https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
  );
  expect(buildTokenApplyUrl('https://panel.example.com/sub/admin/settings?foo=1#bar')).toBe(
    'https://panel.example.com/sub/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
  );
  expect(buildTokenApplyUrl('https://panel.example.com/?q=1#section')).toBe(
    'https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
  );
  expect(buildTokenApplyUrl('https://panel.example.com/myadmin')).toBe(
    'https://panel.example.com/myadmin/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM',
  );
  for (const invalid of ['', 'ftp://example.com', 'https:abc', 'https://', 'https://user@example.com', 'https://panel.example.com\\bad'])
    expect(buildTokenApplyUrl(invalid)).toBe('');
});

it('builds full-scope token upgrade links and canonical L3 admin deep links without invalid tabs', () => {
  expect(buildTokenApplyUrl('https://panel.example.com/admin?foo=1#bar', { scope: 'full' })).toBe(
    'https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=full&name=uTools%20CFSM%20Write',
  );
  expect(
    buildTokenApplyUrl('https://panel.example.com/sub/', {
      scope: 'full',
      name: 'My Ops Key',
      apiIndex: 2,
    }),
  ).toBe(
    'https://panel.example.com/sub/admin?tab=api_tokens&action=create_token&scope=full&name=My%20Ops%20Key&apiIndex=2',
  );

  const base = 'https://panel.example.com/admin/anything?old=1#hash';
  expect(buildAdminDeepLink(base, 'security')).toBe('https://panel.example.com/admin?tab=settings&section=security');
  expect(buildAdminDeepLink(base, 'api_tokens')).toBe('https://panel.example.com/admin?tab=api_tokens');
  expect(buildAdminDeepLink(base, 'cloudflare')).toBe('https://panel.example.com/admin?tab=settings&section=cloudflare');
  expect(buildAdminDeepLink(base, 'notifications')).toBe('https://panel.example.com/admin?tab=settings&section=notifications');
  expect(buildAdminDeepLink(base, 'audit')).toBe('https://panel.example.com/admin?tab=apiMcp');
  expect(buildAdminDeepLink(base, 'display')).toBe('https://panel.example.com/admin?tab=settings&section=display');
  expect(buildAdminDeepLink(base, 'ping')).toBe('https://panel.example.com/admin?tab=settings&section=ping');
  expect(buildAdminDeepLink(base, 'database')).toBe('https://panel.example.com/admin?tab=database');
  expect(buildAdminDeepLink(base, 'themeStore')).toBe('https://panel.example.com/admin?tab=themeStore');
  expect(buildAdminDeepLink(base, 'editServer', { serverId: 'srv-01', apiIndex: 1 })).toBe(
    'https://panel.example.com/admin?edit=srv-01&apiIndex=1',
  );
  expect(buildAdminDeepLink(base, { target: 'editServer', serverId: 'srv-02' })).toBe(
    'https://panel.example.com/admin?edit=srv-02',
  );
  expect(buildAdminDeepLink(base, 'editServer')).toBe('');

  // 严禁输出无效的 tab=alerts 或 tab=audit
  const allTargets = [
    'security',
    'api_tokens',
    'cloudflare',
    'notifications',
    'audit',
    'display',
    'ping',
    'database',
    'themeStore',
  ] as const;
  for (const target of allTargets) {
    const link = buildAdminDeepLink(base, target);
    expect(link).not.toContain('tab=alerts');
    expect(link).not.toContain('tab=audit');
  }
});
