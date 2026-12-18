import { describe, expect, it } from 'vitest';
import {
  computeFleetStats,
  normalizeServerItem,
  normalizeServerList,
} from '../src/lib/normalizer';

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const GB = 1024 * 1024 * 1024;

describe('src/lib/normalizer', () => {
  it('maps full CFSM /api/v1/servers + /api/v1/ddns fields accurately', () => {
    const rawServers = [
      {
        id: '11111111-1111-4111-8111-111111111101',
        name: '香港主节点',
        server_group: '亚太',
        region: 'hk',
        tags: 'CN2, 主力, 低延迟',
        note: '生产入口',
        is_online: true,
        is_hidden: '0',
        sort_order: 2,
        last_updated: NOW - 15_000,
        cpu: 24.6,
        cpu_cores: 4,
        cpu_info: 'AMD EPYC',
        load_avg: '0.45 0.50 0.35',
        ram_used: 2048,
        ram_total: 4096,
        swap_used: 256,
        swap_total: 1024,
        disk_used: 10240,
        disk_total: 40960,
        processes: 100,
        tcp_conn: 60,
        udp_conn: 12,
        net_in_speed: 2_000_000,
        net_out_speed: 4_000_000,
        net_rx_monthly: 200 * GB,
        net_tx_monthly: 300 * GB,
        traffic_limit: '1000',
        traffic_calc_type: 'total',
        traffic_used_bytes: 500 * GB,
        traffic_limit_bytes: 1000 * GB,
        traffic_used_percent: 50,
        traffic_exhausted: false,
        traffic_alert_active: false,
        traffic_overage_action: 'none',
        traffic_throttle_kbps: null,
        reset_day: 5,
        ping_ct: 31.2,
        loss_ct: 0,
        ping_cu: 35.8,
        loss_cu: 0,
        ping_cm: 40.4,
        loss_cm: 1.5,
        ping_bd: false,
        loss_bd: false,
        price: '19.9',
        currency: '$',
        billing_cycle: 'quarter',
        expire_date: '2026-06-15',
        days_until_expire: 14,
        auto_renewal: '1',
        ip_v4: '192.0.2.11',
        ip_v4_address: '192.0.2.11',
        ip_v6: '0',
        ip_v6_address: '',
        os: 'Debian 12',
        arch: 'x86_64',
        boot_time: String(Math.floor((NOW - 3 * 86_400_000) / 1000)),
        asset_meta: {
          provider: 'ExampleCloud',
          instance_id: 'ins-01',
          ssh_alias: 'hk-main',
          ssh_host: '192.0.2.11',
          ssh_port: 2222,
          ssh_user: 'root',
          panel_url: 'https://console.example.com/1',
          renewal_url: 'https://billing.example.com/1',
          purpose: '主力代理',
        },
      },
    ];

    const ddnsItems = [
      {
        server_id: '11111111-1111-4111-8111-111111111101',
        enabled: true,
        domain: 'hk01.example.com',
        domains: ['hk01.example.com'],
        record_types: 'A',
        proxied: false,
        ttl: 120,
        last_synced_ipv4: '192.0.2.99',
        ip_drifted: true,
      },
    ];

    const [item] = normalizeServerList(rawServers, ddnsItems, NOW);
    expect(item.region).toBe('HK');
    expect(item.tags).toEqual(['CN2', '主力', '低延迟']);
    expect(item.isOnline).toBe(true);
    expect(item.ramPercent).toBe(50);
    expect(item.diskPercent).toBe(25);
    expect(item.swapPercent).toBe(25);
    expect(item.trafficUsedPercent).toBe(50);
    expect(item.threeNet.ct.pingMs).toBe(31.2);
    expect(item.threeNet.bd.disabled).toBe(true);
    expect(item.threeNet.minPingMs).toBe(31.2);
    expect(item.ipv4).toBe('192.0.2.11');
    expect(item.ipv6).toBe('');
    expect(item.uptimeSec).toBe(3 * 86400);
    expect(item.autoRenewal).toBe(true);
    expect(item.assetMeta.sshAlias).toBe('hk-main');
    expect(item.assetMeta.sshPort).toBe(2222);
    expect(item.ddns?.domains).toEqual(['hk01.example.com']);
    expect(item.ddns?.ipDrifted).toBe(true);
    expect(item.isCompact).toBe(false);
  });

  it('supports compact=true responses without raw ram_total/disk_total', () => {
    const compact = normalizeServerItem(
      {
        id: 'compact-1',
        name: '精简节点',
        server_group: 'Default',
        region: 'JP',
        tags: 'BGP',
        is_online: true,
        is_hidden: false,
        last_updated: NOW - 20_000,
        cpu: 33.3,
        ram_percent: 62.4,
        disk_percent: 41.2,
        net_in_speed: 500_000,
        net_out_speed: 700_000,
        traffic_used_percent: 88.5,
        traffic_exhausted: false,
        degraded: true,
        ip_v4_address: '198.51.100.2',
        ip_v6_address: '',
      },
      undefined,
      NOW,
    );

    expect(compact.isCompact).toBe(true);
    expect(compact.ramPercent).toBe(62.4);
    expect(compact.diskPercent).toBe(41.2);
    expect(compact.degraded).toBe(true);
    expect(compact.trafficUsedPercent).toBe(88.5);
  });

  it('supports future view=card&include_ddns=true inline DDNS & fallback 300s online threshold', () => {
    const onlineFallback = normalizeServerItem(
      {
        id: 'future-1',
        name: '未来结构节点',
        tags: ['SG', '未来'],
        last_updated: NOW - 120_000,
        net_rx_monthly: 100 * GB,
        net_tx_monthly: 250 * GB,
        traffic_limit: '500',
        traffic_calc_type: 'ul',
        expire_date: '2026-06-11',
        ddns: {
          enabled: true,
          domain: 'sg01.example.com,sg02.example.com',
          record_types: 'both',
          ip_drifted: false,
        },
      },
      undefined,
      NOW,
    );

    expect(onlineFallback.isOnline).toBe(true);
    expect(onlineFallback.tags).toEqual(['SG', '未来']);
    expect(onlineFallback.trafficUsedBytes).toBe(250 * GB);
    expect(onlineFallback.trafficUsedPercent).toBe(50);
    expect(onlineFallback.daysUntilExpire).toBe(11);
    expect(onlineFallback.ddns?.domains).toEqual(['sg01.example.com', 'sg02.example.com']);

    const staleOffline = normalizeServerItem(
      {
        id: 'stale-1',
        name: '超时离线节点',
        last_updated: NOW - 350_000,
        ip_v4: '0',
        ip_v6: '1',
      },
      undefined,
      NOW,
    );
    expect(staleOffline.isOnline).toBe(false);
    expect(staleOffline.ipv4).toBe('');
    expect(staleOffline.ipv6).toBe('');

    const stats = computeFleetStats([onlineFallback, staleOffline]);
    expect(stats.total).toBe(2);
    expect(stats.online).toBe(1);
    expect(stats.offline).toBe(1);
    expect(stats.expiring).toBe(1);
  });
});
