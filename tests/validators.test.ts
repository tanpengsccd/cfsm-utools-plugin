import { describe, expect, it, vi } from 'vitest';
import {
  detectClipboardTokenCandidate,
  isValidFqdn,
  parseAssetMetaExtra,
  parseClipboardTokenCandidate,
  parseDdnsDomains,
  validateAssetMetaPatch,
  validateDdnsConfig,
  validateServerCreate,
  validateServerPatch,
} from '../src/lib/validators';

describe('src/lib/validators', () => {
  it('validates server creation payload and defaults include_install_command to true', () => {
    const emptyName = validateServerCreate({ name: '   ' });
    expect(emptyName.ok).toBe(false);
    expect(emptyName.errors.name).toBeTruthy();

    const longName = validateServerCreate({ name: 'a'.repeat(101) });
    expect(longName.ok).toBe(false);
    expect(longName.errors.name).toContain('100');

    const tooManyTags = validateServerCreate({
      name: 'HK-Edge',
      tags: Array.from({ length: 13 }, (_, i) => `tag${i}`),
    });
    expect(tooManyTags.ok).toBe(false);
    expect(tooManyTags.errors.tags).toContain('12');

    const okRes = validateServerCreate({
      name: '  东京 BGP 新节点  ',
      server_group: '亚太主力',
      region: 'jp',
      tags: 'BGP, 流媒体, BGP',
      note: '测试创建',
      install_options: {
        target_os: 'linux',
        install_mode: 'cfsm-user',
        gh_proxy: 'https://mirror.example.com',
        auto_update: true,
      },
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.value).toMatchObject({
      name: '东京 BGP 新节点',
      server_group: '亚太主力',
      region: 'JP',
      tags: ['BGP', '流媒体'],
      include_install_command: true,
      install_options: {
        target_os: 'linux',
        install_mode: 'cfsm-user',
        gh_proxy: 'https://mirror.example.com/',
        auto_update: true,
      },
    });

    const badProxy = validateServerCreate({
      name: 'HK-1',
      install_options: { gh_proxy: 'javascript:alert(1)' },
    });
    expect(badProxy.ok).toBe(false);
    expect(badProxy.errors['install_options.gh_proxy']).toBeTruthy();
  });

  it('validates server patch fields including billing, calendar date, traffic overage, probes, and CMDB asset_meta', () => {
    // 非法财务、日期、重置日、告警%、超限联动、探针间隔
    const badPatch = validateServerPatch({
      price: -10,
      billing_cycle: 'decade' as never,
      expire_date: '2026-02-30',
      reset_day: 32,
      traffic_alert_percent: 120,
      traffic_overage_action: 'throttle',
      traffic_throttle_kbps: null,
      collect_interval: 7,
      report_interval: 45,
      wss_report_interval: 9,
      connection_mode: 'quic' as never,
      ping_mode: 'udp' as never,
    });
    expect(badPatch.ok).toBe(false);
    expect(badPatch.errors.price).toBeTruthy();
    expect(badPatch.errors.billing_cycle).toBeTruthy();
    expect(badPatch.errors.expire_date).toBeTruthy();
    expect(badPatch.errors.reset_day).toBeTruthy();
    expect(badPatch.errors.traffic_alert_percent).toBeTruthy();
    expect(badPatch.errors.traffic_throttle_kbps).toBeTruthy();
    expect(badPatch.errors.collect_interval).toBeTruthy();
    expect(badPatch.errors.report_interval).toBeTruthy();
    expect(badPatch.errors.wss_report_interval).toBeTruthy();
    expect(badPatch.errors.connection_mode).toBeTruthy();
    expect(badPatch.errors.ping_mode).toBeTruthy();

    // 流量上限为 0 时禁止启用关机/限速超限动作
    const noLimitOverage = validateServerPatch({
      traffic_limit: 0,
      traffic_overage_action: 'shutdown',
    });
    expect(noLimitOverage.ok).toBe(false);
    expect(noLimitOverage.errors.traffic_overage_action).toBeTruthy();

    // 全字段合法编辑
    const goodPatch = validateServerPatch({
      name: '新加坡中转 Pro',
      price: '12.5',
      billing_cycle: 'year',
      currency: '$',
      expire_date: '2027-02-28',
      auto_renewal: true,
      traffic_limit: 2000,
      traffic_calc_type: 'max',
      reset_day: 15,
      traffic_alert_percent: 85,
      traffic_overage_action: 'throttle',
      traffic_throttle_kbps: 2048,
      rx_correction: -12.5,
      tx_correction: 8.2,
      interface: 'eth0',
      collect_interval: 2,
      report_interval: 60,
      wss_report_interval: 3,
      connection_mode: 'auto',
      ping_mode: 'tcp',
      custom_ct: '192.0.2.1:80',
      node_1: '198.51.100.1',
      asset_meta: {
        provider: 'ExampleCloud',
        instance_id: 'sg-pro-01',
        purpose: '亚太中转',
        ssh_alias: 'sg-pro',
        ssh_host: '203.0.113.10',
        ssh_port: 2222,
        ssh_user: 'ops',
        panel_url: 'https://console.example.com/vm/1',
        renewal_url: 'https://billing.example.com/renew/1',
        extra: { rack: 'A1', bgp: true },
        replace_extra: false,
      },
    });
    expect(goodPatch.ok).toBe(true);
    expect(goodPatch.value?.asset_meta?.ssh_port).toBe(2222);
    expect(goodPatch.value?.asset_meta?.extra).toEqual({ rack: 'A1', bgp: true });
  });

  it('blocks XSS protocols, bad SSH ports, and >16KB or malformed JSON in asset_meta', () => {
    const xssMeta = validateAssetMetaPatch({
      ssh_port: 70000,
      ssh_alias: 'bad;rm -rf',
      panel_url: 'javascript:alert(1)',
      renewal_url: 'data:text/html,<h1>xss</h1>',
      extra: '[1,2,3]' as unknown as Record<string, unknown>,
    });
    expect(xssMeta.ok).toBe(false);
    expect(xssMeta.errors['asset_meta.ssh_port']).toBeTruthy();
    expect(xssMeta.errors['asset_meta.ssh_alias']).toBeTruthy();
    expect(xssMeta.errors['asset_meta.panel_url']).toBeTruthy();
    expect(xssMeta.errors['asset_meta.renewal_url']).toBeTruthy();
    expect(xssMeta.errors['asset_meta.extra']).toBeTruthy();

    expect(parseAssetMetaExtra('{invalid json')).toEqual({
      ok: false,
      message: expect.stringContaining('JSON'),
    });

    const hugeExtra = { payload: 'x'.repeat(17 * 1024) };
    expect(parseAssetMetaExtra(hugeExtra)).toEqual({
      ok: false,
      message: expect.stringContaining('16KB'),
    });
  });

  it('parses and validates DDNS domains, enforces <=20 FQDNs, and normalizes TTL when proxied', () => {
    expect(parseDdnsDomains('HK01.example.com, jp01.example.com\n hk01.example.com ; sg01.example.com.')).toEqual([
      'hk01.example.com',
      'jp01.example.com',
      'sg01.example.com',
    ]);

    expect(isValidFqdn('node-01.sub.example.com')).toBe(true);
    expect(isValidFqdn('xn--bcher-kva.example.com')).toBe(true);
    expect(isValidFqdn('*.example.com')).toBe(false);
    expect(isValidFqdn('192.0.2.1')).toBe(false);
    expect(isValidFqdn('https://node.example.com')).toBe(false);
    expect(isValidFqdn('localhost')).toBe(false);

    // proxied=true 自动将任意 TTL 归一为 1 (Auto)
    const proxiedRes = validateDdnsConfig({
      enabled: true,
      rawDomains: 'hk01.example.com\nhk02.example.com',
      record_types: 'both',
      proxied: true,
      ttl: 300,
      zone_id: 'zone_demo_001',
    });
    expect(proxiedRes.ok).toBe(true);
    expect(proxiedRes.value).toEqual({
      enabled: true,
      domains: ['hk01.example.com', 'hk02.example.com'],
      record_types: 'both',
      proxied: true,
      ttl: 1,
      zone_id: 'zone_demo_001',
    });

    // proxied=false 时拒绝无效 TTL（如 30 或 99999）
    const badTtl = validateDdnsConfig({
      enabled: true,
      domains: ['hk01.example.com'],
      record_types: 'A',
      proxied: false,
      ttl: 30,
    });
    expect(badTtl.ok).toBe(false);
    expect(badTtl.errors.ttl).toBeTruthy();

    // 超过 20 个域名拒绝
    const tooMany = validateDdnsConfig({
      enabled: true,
      domains: Array.from({ length: 21 }, (_, i) => `n${i}.example.com`),
      record_types: 'A',
      proxied: false,
      ttl: 120,
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.errors.domains).toContain('20');

    // enabled=true 且无域名拒绝；enabled=false 允许空域名
    expect(validateDdnsConfig({ enabled: true, domains: [], record_types: 'both', proxied: false, ttl: 1 }).ok).toBe(false);
    expect(validateDdnsConfig({ enabled: false, domains: [], record_types: 'both', proxied: false, ttl: 1 }).ok).toBe(true);
  });

  it('detects new CFSM token candidates purely locally from clipboard text without network calls', () => {
    const current = 'cfsm_demo_readonly_token_placeholder';
    const candidate = 'cfsm_demo_full_write_token_placeholder_01';

    expect(parseClipboardTokenCandidate(candidate, current)).toEqual({
      valid: true,
      token: candidate,
    });
    expect(parseClipboardTokenCandidate('cfsm_oat.eyJhbGciOiJIUzI1NiJ9_demo', current).valid).toBe(true);
    expect(parseClipboardTokenCandidate(current, current).valid).toBe(false);
    expect(parseClipboardTokenCandidate('cfsm_short', current).valid).toBe(false);
    expect(parseClipboardTokenCandidate(`${candidate}\n`, current).valid).toBe(false);
    expect(parseClipboardTokenCandidate(`${candidate} extra`, current).valid).toBe(false);
    expect(parseClipboardTokenCandidate('not_a_cfsm_token_at_all_123456', current).valid).toBe(false);

    const reader = vi.fn(() => candidate);
    const detected = detectClipboardTokenCandidate({ readClipboardText: reader }, current);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(detected).toEqual({ valid: true, token: candidate });
  });
});
