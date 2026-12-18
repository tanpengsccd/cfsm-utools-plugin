import { describe, expect, it } from 'vitest';
import { buildMockSnapshot } from '../src/lib/mockBridge';
import { normalizeSnapshot } from '../src/lib/normalizer';
import {
  buildMainPushResults,
  buildSearchIndex,
  extractQueryFromEnterPayload,
  searchServers,
} from '../src/lib/search';

describe('src/lib/search', () => {
  const servers = normalizeSnapshot(buildMockSnapshot(Date.UTC(2026, 5, 1, 12, 0, 0)), Date.UTC(2026, 5, 1, 12, 0, 0));
  const index = buildSearchIndex(servers);

  it('strips VPS / SM / CFSM prefixes from enter payloads cleanly', () => {
    expect(extractQueryFromEnterPayload('text', 'VPS')).toBe('');
    expect(extractQueryFromEnterPayload('text', 'SM')).toBe('');
    expect(extractQueryFromEnterPayload('text', '服务器监控')).toBe('');
    expect(extractQueryFromEnterPayload('regex', 'VPS hk cn2')).toBe('hk cn2');
    expect(extractQueryFromEnterPayload('regex', 'sm   192.0.2')).toBe('192.0.2');
    expect(extractQueryFromEnterPayload('regex', 'CFSM 东京')).toBe('东京');
    expect(extractQueryFromEnterPayload('regex', null)).toBe('');
  });

  it('matches Chinese full pinyin, pinyin initials, region aliases, IP, DDNS, and SSH alias', () => {
    // 首字母 xg -> 香港
    const xg = searchServers(index, { query: 'xg' });
    expect(xg.some((m) => m.server.region === 'HK')).toBe(true);

    // 首字母 dj -> 东京
    const dj = searchServers(index, { query: 'dj' });
    expect(dj.some((m) => m.server.region === 'JP')).toBe(true);

    // 全拼 xinjiapo -> 新加坡
    const xjp = searchServers(index, { query: 'xinjiapo' });
    expect(xjp[0]?.server.region).toBe('SG');

    // 多词 AND：xg cn2 仅命中香港 CN2
    const multi = searchServers(index, { query: 'xg cn2' });
    expect(multi).toHaveLength(1);
    expect(multi[0]?.server.assetMeta.sshAlias).toBe('hk-cn2');

    // IP 前缀与 DDNS 域名匹配
    expect(searchServers(index, { query: '203.0.113.33' })[0]?.server.region).toBe('SG');
    expect(searchServers(index, { query: 'jp-edge.example.com' })[0]?.server.region).toBe('JP');
    expect(searchServers(index, { query: 'kr-dev' })[0]?.server.region).toBe('KR');
  });

  it('filters by quick status filters, inline lexical filters, and hidden flag', () => {
    // 默认隐藏 is_hidden 节点
    expect(searchServers(index, { query: '台北' })).toHaveLength(0);
    expect(searchServers(index, { query: '台北', includeHidden: true })).toHaveLength(1);

    // 快捷过滤：offline / expiring / high-traffic / drifted
    expect(searchServers(index, { filter: 'offline' }).every((m) => !m.server.isOnline)).toBe(true);
    expect(searchServers(index, { filter: 'offline' })).toHaveLength(1);

    const drifted = searchServers(index, { filter: 'drifted' });
    expect(drifted).toHaveLength(1);
    expect(drifted[0]?.server.region).toBe('JP');

    const highTraffic = searchServers(index, { filter: 'high-traffic' });
    expect(highTraffic.length).toBeGreaterThanOrEqual(2);

    // 行内词法过滤：@offline 与 r:us
    expect(searchServers(index, { query: '@offline de' })).toHaveLength(1);
    expect(searchServers(index, { query: 'r:us 备份' })).toHaveLength(1);
  });

  it('builds concise high-density onMainPush results with serverId in option', () => {
    const emptyPush = buildMainPushResults([], 'VPS hk');
    expect(emptyPush).toHaveLength(1);
    expect(emptyPush[0].text).toContain('暂无节点缓存');
    const setup = buildMainPushResults(index, 'sm 日本', 6, false, false);
    expect(setup).toEqual([expect.objectContaining({
      text: expect.stringContaining('未配置 CFSM'), action: 'open-settings',
    })]);
    expect(emptyPush[0]?.action).toBe('open-settings');

    const hkPush = buildMainPushResults(index, 'VPS xg', 6);
    expect(hkPush.length).toBeGreaterThanOrEqual(1);
    expect(hkPush[0]?.text).toContain('香港 CN2 旗舰节点');
    expect(hkPush[0]?.text).toContain('CPU');
    expect(hkPush[0]?.text).toContain('RAM');
    expect(hkPush[0]?.text).toContain('192.0.2.11');
    expect(hkPush[0]?.serverId).toBe('11111111-1111-4111-8111-111111111101');
    expect(hkPush[0]?.action).toBe('select-server');

    const capped = buildMainPushResults(index, 'VPS', 3);
    expect(capped).toHaveLength(3);
  });
});
