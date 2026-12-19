import type { CfsmBridge } from '../types/bridge';
import type {
  AgentCommandOptions,
  AgentCommandResult,
  AutoDiscoveryCommandOptions,
  BridgeFailure,
  BridgeResult,
  CachedSnapshot,
  ClearCacheResult,
  DdnsSyncItemResult,
  DdnsSyncPayload,
  DdnsSyncResult,
  DdnsUpdatePayload,
  FetchSnapshotOptions,
  FetchSnapshotResult,
  OpenExternalResult,
  OpenSshResult,
  PlatformInfo,
  PluginConfig,
  ProxyMode,
  RawCfsmServer,
  RawDdnsItem,
  SaveConfigResult,
  ServerCreatePayload,
  ServerDetailData,
  ServerInstallOptions,
  ServerPatchPayload,
  SshTarget,
  SystemProxyInfo,
  TestConnectionCandidate,
  TestConnectionResult,
  TokenMeta,
  TokenScope,
} from '../types/cfsm';
import { formatSshCommand } from './format';
import { validateDdnsConfig, validateServerCreate, validateServerPatch } from './validators';

const MOCK_STORAGE_CONFIG_KEY = 'cfsm_utools_mock_config_v1';
const MOCK_STORAGE_SNAPSHOT_KEY = 'cfsm_utools_mock_snapshot_v1';

const ALLOWED_MOCK_PROXY_MODES = new Set<ProxyMode>(['system', 'direct', 'custom']);
const ALLOWED_MOCK_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);

const DEFAULT_MOCK_CONFIG: PluginConfig = {
  baseUrl: 'https://panel.example.com',
  apiToken: 'cfsm_demo_token_placeholder_0001',
  customUserAgent: 'CFSM-uTools-Plugin/0.1.0',
  refreshCooldownSec: 30,
  ddnsRefreshIntervalSec: 600,
  requestTimeoutMs: 8000,
  requestTimeoutSec: 8,
  proxyMode: 'system',
  proxyUrl: '',
  theme: 'system',
  autoHideAfterAction: false,
  defaultAction: 'copy-ip',
  showHiddenServers: false,
  preferredIpVersion: 'v4',
  compactCards: false,
  tokenScope: 'full',
  tokenMeta: null,
  dangerUndoDelaySec: 10,
};

function resolveEffectiveMockScope(configScope?: TokenScope, tokenHint?: string): 'read' | 'full' {
  if (typeof window !== 'undefined') {
    const winScope = window.__CFSM_MOCK_SCOPE__;
    if (winScope === 'read' || winScope === 'full') return winScope;
    try {
      const params = new URLSearchParams(window.location?.search || '');
      const queryScope = params.get('mockScope')?.trim().toLowerCase();
      if (queryScope === 'read' || queryScope === 'full') return queryScope;
    } catch {
      // 忽略非法 location.search
    }
  }
  if (tokenHint) {
    const lower = tokenHint.toLowerCase();
    if (lower.includes('readonly') || lower.includes('_read_')) return 'read';
    if (lower.includes('write') || lower.includes('_full_')) return 'full';
  }
  if (configScope === 'read' || configScope === 'full') return configScope;
  return 'full';
}

function buildMockTokenMeta(scope: 'read' | 'full'): TokenMeta {
  return {
    scope,
    source: 'me',
    kind: 'api_token',
    name: scope === 'full' ? 'uTools CFSM Write (Mock)' : 'uTools CFSM Read (Mock)',
    tokenPrefix: scope === 'full' ? 'cfsm_demo_wr...' : 'cfsm_demo_rd...',
    expiresAt: null,
    canRead: true,
    canMutate: scope === 'full',
    canManageCredentials: false,
    detectedAt: Date.now(),
  };
}

function buildReadonlyFailure(tokenMeta: TokenMeta): BridgeFailure {
  return {
    ok: false,
    code: 'FORBIDDEN_READONLY',
    errorCode: 'FORBIDDEN_READONLY',
    httpStatus: 403,
    message: '当前为只读令牌（scope: read），需要完整读写令牌（scope: full）才能执行此操作',
    tokenMeta,
  };
}

function buildMockAgentCommand(
  baseUrl: string,
  options: {
    mode: 'install' | 'uninstall';
    target_os: 'linux' | 'docker' | 'windows' | 'mac';
    serverId?: string;
    install_mode?: 'current-user' | 'cfsm-user';
    gh_proxy?: string;
    version?: string;
    auto_update?: boolean;
    name?: string;
    autoDiscovery?: boolean;
  },
): AgentCommandResult {
  const host = (baseUrl || 'https://panel.example.com').replace(/\/+$/, '');
  const secret = 'demo_api_secret_placeholder';
  const proxyPrefix = options.gh_proxy ? `${options.gh_proxy.replace(/\/+$/, '')}/` : '';
  const verFlag = options.version ? ` --version ${options.version}` : '';
  const autoUpdFlag = options.auto_update ? ' --auto-update' : '';
  const idPart = options.serverId ? ` --id ${options.serverId}` : '';
  const namePart = options.name ? ` --name "${options.name.replace(/"/g, '')}"` : '';

  if (options.mode === 'uninstall') {
    if (options.target_os === 'windows') {
      return {
        command: `irm ${proxyPrefix}https://raw.example.com/cfsm-agent/uninstall.ps1 | iex`,
        mode: 'uninstall',
        targetOs: 'windows',
      };
    }
    if (options.target_os === 'docker') {
      return {
        command: 'docker rm -f cfsm-agent',
        mode: 'uninstall',
        targetOs: 'docker',
      };
    }
    return {
      command: `curl -fsSL ${proxyPrefix}https://raw.example.com/cfsm-agent/install.sh | bash -s -- uninstall`,
      mode: 'uninstall',
      targetOs: options.target_os,
    };
  }

  if (options.target_os === 'docker') {
    return {
      command: `docker run -d --name cfsm-agent --restart unless-stopped -e CFSM_HOST=${host} -e CFSM_SECRET=${secret}${options.serverId ? ` -e CFSM_ID=${options.serverId}` : ''} ghcr.io/example/cfsm-agent:latest`,
      mode: 'install',
      targetOs: 'docker',
      ...(options.autoDiscovery ? { autoDiscoveryEnabled: true } : {}),
    };
  }
  if (options.target_os === 'windows') {
    return {
      command: `irm ${proxyPrefix}https://raw.example.com/cfsm-agent/install.ps1 | iex; Install-CfsmAgent -Host ${host} -Secret ${secret}${options.serverId ? ` -Id ${options.serverId}` : ''}`,
      mode: 'install',
      targetOs: 'windows',
      ...(options.autoDiscovery ? { autoDiscoveryEnabled: true } : {}),
    };
  }
  const userFlag = options.install_mode === 'cfsm-user' ? ' --user cfsm' : '';
  return {
    command: `curl -fsSL ${proxyPrefix}https://raw.example.com/cfsm-agent/install.sh | bash -s -- --host ${host} --secret ${secret}${idPart}${namePart}${userFlag}${verFlag}${autoUpdFlag}`,
    mode: 'install',
    targetOs: options.target_os,
    ...(options.autoDiscovery ? { autoDiscoveryEnabled: true } : {}),
  };
}

export function validateProxyUrl(raw: string): { ok: true; value: string; sanitized: string } | { ok: false; message: string } {
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    return { ok: false, message: '代理地址包含非法控制字符' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: '', sanitized: '' };
  }
  if (trimmed.length > 512) {
    return { ok: false, message: '代理地址长度不能超过 512 个字符' };
  }
  try {
    if (!/^[a-z0-9]+:\/\//i.test(trimmed)) {
      return { ok: false, message: '请填写完整代理地址，包含 http://、https://、socks5:// 或 socks5h://' };
    }
    const parsed = new URL(trimmed);
    if (!ALLOWED_MOCK_PROXY_PROTOCOLS.has(parsed.protocol)) {
      return { ok: false, message: '代理地址仅支持 http://、https://、socks5:// 或 socks5h:// 协议' };
    }
    if (!parsed.hostname || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/')) {
      return { ok: false, message: '代理地址格式无效' };
    }
    const defaultPort = parsed.protocol === 'https:' ? 443 : parsed.protocol === 'http:' ? 80 : 1080;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, message: '代理端口必须是 1..65535 的整数' };
    }
    return { ok: true, value: trimmed, sanitized: `${parsed.protocol}//${parsed.hostname}:${port}` };
  } catch {
    return { ok: false, message: '代理地址格式无效' };
  }
}

function normalizeMockConfig(raw: Partial<PluginConfig> | null | undefined): PluginConfig {
  const merged = { ...DEFAULT_MOCK_CONFIG, ...(raw || {}) };
  const timeoutSecRaw =
    raw?.requestTimeoutSec !== undefined
      ? Number(raw.requestTimeoutSec)
      : raw?.requestTimeoutMs !== undefined
        ? Number(raw.requestTimeoutMs) / 1000
        : DEFAULT_MOCK_CONFIG.requestTimeoutSec;
  const requestTimeoutSec = Number.isFinite(timeoutSecRaw)
    ? Math.max(3, Math.min(30, Math.round(timeoutSecRaw)))
    : DEFAULT_MOCK_CONFIG.requestTimeoutSec;
  const checkedProxy = validateProxyUrl(String(merged.proxyUrl ?? ''));
  const proxyUrl = checkedProxy.ok ? checkedProxy.value : '';
  let proxyMode: ProxyMode = ALLOWED_MOCK_PROXY_MODES.has(merged.proxyMode) ? merged.proxyMode : 'system';
  if (proxyMode === 'custom' && !proxyUrl) proxyMode = 'system';
  const dangerUndoDelaySec = Math.max(
    0,
    Math.min(60, Math.round(Number(merged.dangerUndoDelaySec ?? DEFAULT_MOCK_CONFIG.dangerUndoDelaySec) || 0)),
  );
  const tokenScope =
    merged.tokenScope === 'read' || merged.tokenScope === 'full' || merged.tokenScope === 'unknown'
      ? merged.tokenScope
      : DEFAULT_MOCK_CONFIG.tokenScope;
  return {
    ...merged,
    requestTimeoutSec,
    requestTimeoutMs: requestTimeoutSec * 1000,
    proxyMode,
    proxyUrl,
    tokenScope,
    tokenMeta: merged.tokenMeta ?? null,
    dangerUndoDelaySec,
  };
}

function daysFromNowDate(days: number, nowMs: number): string {
  const date = new Date(nowMs + days * 86_400_000);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildMockSnapshot(nowMs = Date.now()): CachedSnapshot {
  const GB = 1024 * 1024 * 1024;
  const rawServers: Record<string, unknown>[] = [
    {
      id: '11111111-1111-4111-8111-111111111101',
      name: '香港 CN2 旗舰节点',
      server_group: '亚太主力',
      region: 'HK',
      tags: 'CN2,主力,低延迟',
      note: '核心业务入口与个人代理主节点',
      is_online: true,
      is_hidden: '0',
      sort_order: 1,
      last_updated: nowMs - 12_000,
      cpu: 18.4,
      cpu_cores: 4,
      cpu_info: 'AMD EPYC 7763 64-Core Processor',
      load_avg: '0.24 0.31 0.28',
      ram_used: 1820,
      ram_total: 4096,
      swap_used: 64,
      swap_total: 1024,
      disk_used: 14800,
      disk_total: 40960,
      processes: 112,
      tcp_conn: 84,
      udp_conn: 19,
      net_in_speed: 3_420_000,
      net_out_speed: 6_890_000,
      net_rx_monthly: Math.round(145 * GB),
      net_tx_monthly: Math.round(215 * GB),
      traffic_limit: '1000',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(360 * GB),
      traffic_limit_bytes: 1000 * GB,
      traffic_used_percent: 36.0,
      traffic_exhausted: false,
      traffic_alert_active: false,
      traffic_overage_action: 'none',
      traffic_throttle_kbps: null,
      reset_day: 1,
      ping_ct: 28.4,
      loss_ct: 0,
      ping_cu: 33.1,
      loss_cu: 0,
      ping_cm: 36.8,
      loss_cm: 0,
      ping_bd: 26.2,
      loss_bd: 0,
      price: '29.9',
      currency: '$',
      billing_cycle: 'quarter',
      expire_date: daysFromNowDate(68, nowMs),
      days_until_expire: 68,
      auto_renewal: '1',
      ip_v4: '192.0.2.11',
      ip_v4_address: '192.0.2.11',
      ip_v6: '2001:db8:10::11',
      ip_v6_address: '2001:db8:10::11',
      os: 'Debian GNU/Linux 12',
      arch: 'x86_64',
      kernel_version: '6.1.0-28-amd64',
      agent_version: '2.4.1',
      boot_time: String(Math.floor((nowMs - 42 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: false,
        degraded_reasons: [],
      },
      asset_meta: {
        provider: 'ExampleCloud HK',
        instance_id: 'hk-cn2-01',
        ssh_alias: 'hk-cn2',
        ssh_host: '192.0.2.11',
        ssh_port: 2222,
        ssh_user: 'root',
        panel_url: 'https://console.example.com/instances/hk-cn2-01',
        renewal_url: 'https://billing.example.com/renew/hk-cn2-01',
        purpose: '亚太核心网关与日常办公',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      name: '东京 BGP 线路机',
      server_group: '亚太主力',
      region: 'JP',
      tags: 'BGP,流媒体,DDNS',
      note: '动态 IP 需关注 DDNS 漂移同步状态',
      is_online: true,
      is_hidden: '0',
      sort_order: 2,
      last_updated: nowMs - 25_000,
      cpu: 42.6,
      cpu_cores: 2,
      cpu_info: 'Intel Xeon Platinum 8375C',
      load_avg: '0.88 0.72 0.65',
      ram_used: 1410,
      ram_total: 2048,
      swap_used: 120,
      swap_total: 1024,
      disk_used: 18500,
      disk_total: 30720,
      processes: 96,
      tcp_conn: 142,
      udp_conn: 34,
      net_in_speed: 5_120_000,
      net_out_speed: 4_860_000,
      net_rx_monthly: Math.round(280 * GB),
      net_tx_monthly: Math.round(310 * GB),
      traffic_limit: '1000',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(590 * GB),
      traffic_limit_bytes: 1000 * GB,
      traffic_used_percent: 59.0,
      traffic_exhausted: false,
      traffic_alert_active: false,
      traffic_overage_action: 'none',
      traffic_throttle_kbps: null,
      reset_day: 5,
      ping_ct: 62.5,
      loss_ct: 0,
      ping_cu: 54.0,
      loss_cu: 0,
      ping_cm: 71.2,
      loss_cm: 1.5,
      ping_bd: 48.0,
      loss_bd: 0,
      price: '120',
      currency: '¥',
      billing_cycle: 'year',
      expire_date: daysFromNowDate(122, nowMs),
      days_until_expire: 122,
      auto_renewal: '0',
      ip_v4: '198.51.100.22',
      ip_v4_address: '198.51.100.22',
      ip_v6: '2001:db8:20::22',
      ip_v6_address: '2001:db8:20::22',
      os: 'Ubuntu 24.04 LTS',
      arch: 'amd64',
      kernel_version: '6.8.0-49-generic',
      agent_version: '2.4.1',
      boot_time: String(Math.floor((nowMs - 19 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: false,
        degraded_reasons: [],
      },
      asset_meta: {
        provider: 'TokyoNet Demo',
        instance_id: 'jp-bgp-02',
        ssh_alias: 'jp-bgp',
        ssh_host: 'jp01.example.com',
        ssh_port: 22,
        ssh_user: 'ubuntu',
        panel_url: 'https://console.example.com/instances/jp-bgp-02',
        renewal_url: '',
        purpose: '东京出口与流媒体解锁',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111103',
      name: '新加坡高流量中转',
      server_group: '亚太主力',
      region: 'SG',
      tags: '中转,高流量,告警',
      note: '月底流量接近阈值，注意观察配额',
      is_online: true,
      is_hidden: '0',
      sort_order: 3,
      last_updated: nowMs - 18_000,
      cpu: 56.2,
      cpu_cores: 2,
      cpu_info: 'AMD EPYC 7543P',
      load_avg: '1.15 1.04 0.92',
      ram_used: 1580,
      ram_total: 2048,
      swap_used: 210,
      swap_total: 1024,
      disk_used: 12200,
      disk_total: 25600,
      processes: 108,
      tcp_conn: 268,
      udp_conn: 52,
      net_in_speed: 14_200_000,
      net_out_speed: 15_600_000,
      net_rx_monthly: Math.round(924 * GB),
      net_tx_monthly: Math.round(880 * GB),
      traffic_limit: '1000',
      traffic_calc_type: 'max',
      traffic_used_bytes: Math.round(924 * GB),
      traffic_limit_bytes: 1000 * GB,
      traffic_used_percent: 92.4,
      traffic_exhausted: false,
      traffic_alert_active: true,
      traffic_overage_action: 'throttle',
      traffic_throttle_kbps: 2048,
      reset_day: 1,
      ping_ct: 74.5,
      loss_ct: 0,
      ping_cu: 68.0,
      loss_cu: 0,
      ping_cm: 62.1,
      loss_cm: 0,
      ping_bd: 66.4,
      loss_bd: 0,
      price: '6.5',
      currency: '$',
      billing_cycle: 'month',
      expire_date: daysFromNowDate(18, nowMs),
      days_until_expire: 18,
      auto_renewal: '0',
      ip_v4: '203.0.113.33',
      ip_v4_address: '203.0.113.33',
      ip_v6: '0',
      ip_v6_address: '',
      os: 'Debian GNU/Linux 12',
      arch: 'x86_64',
      kernel_version: '6.1.0-27-amd64',
      agent_version: '2.4.0',
      boot_time: String(Math.floor((nowMs - 85 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: false,
        degraded_reasons: [],
      },
      asset_meta: {
        provider: 'LionCity Cloud',
        instance_id: 'sg-relay-03',
        ssh_alias: 'sg-relay',
        ssh_host: '203.0.113.33',
        ssh_port: 22022,
        ssh_user: 'ops',
        panel_url: 'https://console.example.com/instances/sg-relay-03',
        renewal_url: 'https://billing.example.com/renew/sg-relay-03',
        purpose: '东南亚中转转发',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111104',
      name: '美西洛杉矶大盘鸡',
      server_group: '欧美存储',
      region: 'US',
      tags: '存储,备份,即将到期',
      note: '用于对象存储归档与异地备份，到期前需决定是否续费',
      is_online: true,
      is_hidden: '0',
      sort_order: 4,
      last_updated: nowMs - 30_000,
      cpu: 12.1,
      cpu_cores: 2,
      cpu_info: 'Intel Xeon E5-2690 v4',
      load_avg: '0.18 0.22 0.19',
      ram_used: 960,
      ram_total: 2048,
      swap_used: 0,
      swap_total: 1024,
      disk_used: 1_420_000,
      disk_total: 2_097_152,
      processes: 84,
      tcp_conn: 32,
      udp_conn: 8,
      net_in_speed: 620_000,
      net_out_speed: 410_000,
      net_rx_monthly: Math.round(410 * GB),
      net_tx_monthly: Math.round(320 * GB),
      traffic_limit: '4000',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(730 * GB),
      traffic_limit_bytes: 4000 * GB,
      traffic_used_percent: 18.25,
      traffic_exhausted: false,
      traffic_alert_active: false,
      traffic_overage_action: 'none',
      traffic_throttle_kbps: null,
      reset_day: 15,
      ping_ct: 148.2,
      loss_ct: 0,
      ping_cu: 139.6,
      loss_cu: 0,
      ping_cm: 162.4,
      loss_cm: 0.5,
      ping_bd: 141.0,
      loss_bd: 0,
      price: '24.0',
      currency: '$',
      billing_cycle: 'year',
      expire_date: daysFromNowDate(4, nowMs),
      days_until_expire: 4,
      auto_renewal: '0',
      ip_v4: '192.0.2.44',
      ip_v4_address: '192.0.2.44',
      ip_v6: '2001:db8:40::44',
      ip_v6_address: '2001:db8:40::44',
      os: 'Debian GNU/Linux 12',
      arch: 'x86_64',
      kernel_version: '6.1.0-26-amd64',
      agent_version: '2.4.1',
      boot_time: String(Math.floor((nowMs - 140 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: false,
        degraded_reasons: [],
      },
      asset_meta: {
        provider: 'PacificHost Demo',
        instance_id: 'us-lax-storage-04',
        ssh_alias: 'us-backup',
        ssh_host: '192.0.2.44',
        ssh_port: 22,
        ssh_user: 'backup',
        panel_url: 'https://console.example.com/instances/us-lax-04',
        renewal_url: 'https://billing.example.com/renew/us-lax-04',
        purpose: '2TB 异地冷备份',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111105',
      name: '法兰克福欧洲备机',
      server_group: '欧美存储',
      region: 'DE',
      tags: '欧洲,离线,备机',
      note: '维护窗口后尚未恢复上报，需 SSH 或控制台排查',
      is_online: false,
      is_hidden: '0',
      sort_order: 5,
      last_updated: nowMs - 2 * 3_600_000,
      cpu: 0,
      cpu_cores: 2,
      cpu_info: 'AMD EPYC 7443P',
      load_avg: '0.00 0.00 0.00',
      ram_used: 0,
      ram_total: 4096,
      swap_used: 0,
      swap_total: 0,
      disk_used: 9200,
      disk_total: 40960,
      processes: 0,
      tcp_conn: 0,
      udp_conn: 0,
      net_in_speed: 0,
      net_out_speed: 0,
      net_rx_monthly: Math.round(52 * GB),
      net_tx_monthly: Math.round(48 * GB),
      traffic_limit: '2000',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(100 * GB),
      traffic_limit_bytes: 2000 * GB,
      traffic_used_percent: 5.0,
      traffic_exhausted: false,
      traffic_alert_active: false,
      traffic_overage_action: 'none',
      traffic_throttle_kbps: null,
      reset_day: 1,
      ping_ct: null,
      loss_ct: null,
      ping_cu: null,
      loss_cu: null,
      ping_cm: null,
      loss_cm: null,
      ping_bd: null,
      loss_bd: null,
      price: '4.5',
      currency: '€',
      billing_cycle: 'month',
      expire_date: daysFromNowDate(27, nowMs),
      days_until_expire: 27,
      auto_renewal: '1',
      ip_v4: '198.51.100.55',
      ip_v4_address: '198.51.100.55',
      ip_v6: '2001:db8:50::55',
      ip_v6_address: '2001:db8:50::55',
      os: 'Ubuntu 22.04 LTS',
      arch: 'x86_64',
      kernel_version: '5.15.0-125-generic',
      agent_version: '2.3.9',
      boot_time: '',
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: false,
        degraded_reasons: [],
      },
      asset_meta: {
        provider: 'EuroCloud Demo',
        instance_id: 'de-fra-05',
        ssh_alias: 'de-fra',
        ssh_host: '198.51.100.55',
        ssh_port: 22,
        ssh_user: 'root',
        panel_url: 'https://console.example.com/instances/de-fra-05',
        renewal_url: '',
        purpose: '欧洲区容灾备机',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111106',
      name: '首尔轻量开发机',
      server_group: '开发测试',
      region: 'KR',
      tags: '开发,ARM,丢包',
      note: '晚高峰电信绕路超时、移动丢包偏高',
      is_online: true,
      is_hidden: '0',
      sort_order: 6,
      last_updated: nowMs - 14_000,
      cpu: 31.0,
      cpu_cores: 4,
      cpu_info: 'ARM Neoverse-N1',
      load_avg: '0.52 0.48 0.40',
      ram_used: 3120,
      ram_total: 8192,
      swap_used: 0,
      swap_total: 2048,
      disk_used: 26400,
      disk_total: 81920,
      processes: 134,
      tcp_conn: 51,
      udp_conn: 11,
      net_in_speed: 980_000,
      net_out_speed: 740_000,
      net_rx_monthly: Math.round(64 * GB),
      net_tx_monthly: Math.round(58 * GB),
      traffic_limit: '2000',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(122 * GB),
      traffic_limit_bytes: 2000 * GB,
      traffic_used_percent: 6.1,
      traffic_exhausted: false,
      traffic_alert_active: false,
      traffic_overage_action: 'none',
      traffic_throttle_kbps: null,
      reset_day: 1,
      ping_ct: 0,
      loss_ct: 100,
      ping_cu: 49.5,
      loss_cu: 0,
      ping_cm: 218.0,
      loss_cm: 62.5,
      ping_bd: 44.2,
      loss_bd: 0,
      price: '0',
      currency: '$',
      billing_cycle: 'month',
      expire_date: '',
      days_until_expire: null,
      auto_renewal: '0',
      ip_v4: '203.0.113.66',
      ip_v4_address: '203.0.113.66',
      ip_v6: '2001:db8:60::66',
      ip_v6_address: '2001:db8:60::66',
      os: 'Ubuntu 24.04 LTS',
      arch: 'aarch64',
      kernel_version: '6.8.0-49-generic',
      agent_version: '2.4.1',
      boot_time: String(Math.floor((nowMs - 11 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: true,
        has_high_loss: true,
        timed_out_probes: [{ key: 'ct', label: '电信' }],
        high_loss_probes: [{ key: 'cm', label: '移动', loss: 62.5 }],
        degraded: true,
        degraded_reasons: [
          { code: 'probe_timeout', label: '电信超时', detail: '监测点「电信」检测延迟超时' },
          { code: 'high_loss', label: '移动丢包 62.5%', detail: '监测点「移动」丢包率 62.5%（> 50%）' },
        ],
      },
      asset_meta: {
        provider: 'SeoulCloud Free',
        instance_id: 'kr-arm-dev-06',
        ssh_alias: 'kr-dev',
        ssh_host: '203.0.113.66',
        ssh_port: 22,
        ssh_user: 'dev',
        panel_url: 'https://console.example.com/instances/kr-arm-06',
        renewal_url: '',
        purpose: 'ARM CI 与轻量开发环境',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111107',
      name: '伦敦限速观察节点',
      server_group: '开发测试',
      region: 'GB',
      tags: '英国,限速,IPv6',
      note: '当月流量已耗尽并自动触发 1024 kb/s 限速',
      is_online: true,
      is_hidden: '0',
      sort_order: 7,
      last_updated: nowMs - 20_000,
      cpu: 78.5,
      cpu_cores: 1,
      cpu_info: 'Intel Xeon Gold 6148',
      load_avg: '1.62 1.48 1.31',
      ram_used: 890,
      ram_total: 1024,
      swap_used: 310,
      swap_total: 512,
      disk_used: 15800,
      disk_total: 20480,
      processes: 76,
      tcp_conn: 45,
      udp_conn: 6,
      net_in_speed: 112_000,
      net_out_speed: 125_000,
      net_rx_monthly: Math.round(260 * GB),
      net_tx_monthly: Math.round(255 * GB),
      traffic_limit: '500',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(515 * GB),
      traffic_limit_bytes: 500 * GB,
      traffic_used_percent: 103.0,
      traffic_exhausted: true,
      traffic_alert_active: true,
      traffic_overage_action: 'throttle',
      traffic_throttle_kbps: 1024,
      reset_day: 1,
      ping_ct: 185.0,
      loss_ct: 2.0,
      ping_cu: 172.0,
      loss_cu: 0,
      ping_cm: 196.4,
      loss_cm: 3.5,
      ping_bd: false,
      loss_bd: false,
      price: '12',
      currency: '$',
      billing_cycle: 'year',
      expire_date: daysFromNowDate(210, nowMs),
      days_until_expire: 210,
      auto_renewal: '0',
      ip_v4: '0',
      ip_v4_address: '',
      ip_v6: '2001:db8:70::77',
      ip_v6_address: '2001:db8:70::77',
      os: 'Alpine Linux 3.20',
      arch: 'x86_64',
      kernel_version: '6.6.52-0-virt',
      agent_version: '2.4.1',
      boot_time: String(Math.floor((nowMs - 6 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: true,
        degraded_reasons: [
          { code: 'traffic_throttle', label: '限速 1024 kb/s', detail: '月流量已用尽，已限速 1024 kb/s' },
        ],
      },
      asset_meta: {
        provider: 'ThamesVPS Demo',
        instance_id: 'uk-lon-v6-07',
        ssh_alias: '',
        ssh_host: '2001:db8:70::77',
        ssh_port: 22,
        ssh_user: 'root',
        panel_url: '',
        renewal_url: '',
        purpose: '纯 IPv6 探测与限速测试',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111108',
      name: '台北归档隐藏节点',
      server_group: '归档',
      region: 'TW',
      tags: '隐藏,归档',
      note: '仅开启显示隐藏节点时可见',
      is_online: true,
      is_hidden: '1',
      sort_order: 99,
      last_updated: nowMs - 45_000,
      cpu: 4.2,
      cpu_cores: 1,
      cpu_info: 'Intel Xeon Silver 4214',
      load_avg: '0.05 0.04 0.03',
      ram_used: 240,
      ram_total: 1024,
      swap_used: 0,
      swap_total: 512,
      disk_used: 4100,
      disk_total: 20480,
      processes: 52,
      tcp_conn: 12,
      udp_conn: 2,
      net_in_speed: 24_000,
      net_out_speed: 18_000,
      net_rx_monthly: Math.round(12 * GB),
      net_tx_monthly: Math.round(9 * GB),
      traffic_limit: '500',
      traffic_calc_type: 'total',
      traffic_used_bytes: Math.round(21 * GB),
      traffic_limit_bytes: 500 * GB,
      traffic_used_percent: 4.2,
      traffic_exhausted: false,
      traffic_alert_active: false,
      traffic_overage_action: 'none',
      traffic_throttle_kbps: null,
      reset_day: 1,
      ping_ct: 45.0,
      loss_ct: 0,
      ping_cu: 48.0,
      loss_cu: 0,
      ping_cm: 51.0,
      loss_cm: 0,
      ping_bd: 42.0,
      loss_bd: 0,
      price: '3.0',
      currency: '$',
      billing_cycle: 'month',
      expire_date: daysFromNowDate(95, nowMs),
      days_until_expire: 95,
      auto_renewal: '0',
      ip_v4: '192.0.2.88',
      ip_v4_address: '192.0.2.88',
      ip_v6: '0',
      ip_v6_address: '',
      os: 'Debian GNU/Linux 12',
      arch: 'x86_64',
      kernel_version: '6.1.0-28-amd64',
      agent_version: '2.4.1',
      boot_time: String(Math.floor((nowMs - 60 * 86_400_000) / 1000)),
      probe_health: {
        has_timeout: false,
        has_high_loss: false,
        timed_out_probes: [],
        high_loss_probes: [],
        degraded: false,
        degraded_reasons: [],
      },
      asset_meta: {
        provider: 'FormosaNet Demo',
        instance_id: 'tw-tpe-08',
        ssh_alias: 'tw-archive',
        ssh_host: '192.0.2.88',
        ssh_port: 22,
        ssh_user: 'root',
        panel_url: '',
        renewal_url: '',
        purpose: '隐藏归档节点',
      },
    },
  ];

  const ddnsItems: Record<string, unknown>[] = [
    {
      server_id: '11111111-1111-4111-8111-111111111101',
      server_name: '香港 CN2 旗舰节点',
      server_group: '亚太主力',
      current_ipv4: '192.0.2.11',
      current_ipv6: '2001:db8:10::11',
      enabled: true,
      domain: 'hk01.example.com',
      domains: ['hk01.example.com'],
      record_types: 'both',
      proxied: false,
      ttl: 120,
      zone_id: 'zone_demo_001',
      last_synced_ipv4: '192.0.2.11',
      last_synced_ipv6: '2001:db8:10::11',
      last_synced_at: nowMs - 300_000,
      last_trigger: 'auto',
      last_status: 'ok',
      last_error: '',
      ip_drifted: false,
    },
    {
      server_id: '11111111-1111-4111-8111-111111111102',
      server_name: '东京 BGP 线路机',
      server_group: '亚太主力',
      current_ipv4: '198.51.100.22',
      current_ipv6: '2001:db8:20::22',
      enabled: true,
      domain: 'jp01.example.com,jp-edge.example.com',
      domains: ['jp01.example.com', 'jp-edge.example.com'],
      record_types: 'both',
      proxied: false,
      ttl: 60,
      zone_id: 'zone_demo_001',
      last_synced_ipv4: '198.51.100.20',
      last_synced_ipv6: '2001:db8:20::22',
      last_synced_at: nowMs - 1_800_000,
      last_trigger: 'auto',
      last_status: 'ok',
      last_error: '',
      ip_drifted: true,
    },
    {
      server_id: '11111111-1111-4111-8111-111111111103',
      server_name: '新加坡高流量中转',
      server_group: '亚太主力',
      current_ipv4: '203.0.113.33',
      current_ipv6: '',
      enabled: true,
      domain: 'sg01.example.com',
      domains: ['sg01.example.com'],
      record_types: 'A',
      proxied: false,
      ttl: 120,
      zone_id: 'zone_demo_001',
      last_synced_ipv4: '203.0.113.33',
      last_synced_ipv6: '',
      last_synced_at: nowMs - 900_000,
      last_trigger: 'manual',
      last_status: 'unchanged',
      last_error: '',
      ip_drifted: false,
    },
  ];

  return {
    schemaVersion: 1,
    sourceBaseUrl: 'https://panel.example.com',
    fetchedAt: nowMs,
    ddnsFetchedAt: nowMs,
    etag: 'W/"mock-etag-v1"',
    ddnsGlobalEnabled: true,
    rawServers,
    ddnsItems,
    meta: {
      total: rawServers.length,
      compact: false,
      inlineDdns: false,
    },
  };
}

function readLocalStorageJson<T>(key: string): T | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeLocalStorageJson(key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 浏览器隐私模式可能禁止 localStorage
  }
}

export function createMockBridge(): CfsmBridge {
  let memoryConfig: PluginConfig = normalizeMockConfig(
    readLocalStorageJson<Partial<PluginConfig>>(MOCK_STORAGE_CONFIG_KEY),
  );
  let memorySnapshot: CachedSnapshot | null =
    readLocalStorageJson<CachedSnapshot>(MOCK_STORAGE_SNAPSHOT_KEY) || buildMockSnapshot();
  let activeMockTestCancel: (() => void) | null = null;
  let memoryClipboardText = '';
  let mockIdCounter = 100;

  function currentTokenMeta(tokenHint?: string): TokenMeta {
    const scope = resolveEffectiveMockScope(memoryConfig.tokenScope, tokenHint);
    return buildMockTokenMeta(scope);
  }

  function ensureSnapshot(): CachedSnapshot {
    if (!memorySnapshot) {
      memorySnapshot = buildMockSnapshot(Date.now());
      memorySnapshot.sourceBaseUrl = memoryConfig.baseUrl || 'https://panel.example.com';
    }
    return memorySnapshot;
  }

  function persistSnapshot(): void {
    if (memorySnapshot) {
      writeLocalStorageJson(MOCK_STORAGE_SNAPSHOT_KEY, memorySnapshot);
    }
  }

  function requireWriteAccess(): BridgeFailure | null {
    const meta = currentTokenMeta();
    if (meta.scope !== 'full') {
      return buildReadonlyFailure(meta);
    }
    return null;
  }

  return {
    ensureMainPush(): boolean {
      return false;
    },

    getPlatform(): PlatformInfo {
      const dark = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false;
      return {
        isMacOS: true,
        isWindows: false,
        isLinux: false,
        isDarkColors: dark,
        isDev: true,
        localDataPath: 'mock://local-data',
      };
    },

    async getSystemProxyInfo(): Promise<SystemProxyInfo> {
      return {
        detected: false,
        proxyUrl: '',
        protocol: '',
        source: 'none',
        summary: '演示环境未探测系统代理，将直接连接',
      };
    },

    loadConfig(): PluginConfig {
      const meta = currentTokenMeta();
      return {
        ...memoryConfig,
        tokenScope: meta.scope,
        tokenMeta: memoryConfig.tokenMeta || meta,
      };
    },

    saveConfig(partial: Partial<PluginConfig>): SaveConfigResult {
      let nextBaseUrl = memoryConfig.baseUrl;
      if (partial.baseUrl !== undefined) {
        const trimmed = partial.baseUrl.trim();
        if (trimmed) {
          try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              return { ok: false, errorCode: 'INVALID_URL', message: '面板地址仅支持 http:// 或 https:// 协议' };
            }
            if (parsed.username || parsed.password) {
              return { ok: false, errorCode: 'INVALID_URL', message: '面板地址不得包含内嵌用户名或密码' };
            }
            nextBaseUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
          } catch {
            return { ok: false, errorCode: 'INVALID_URL', message: '面板地址格式无效' };
          }
        } else {
          nextBaseUrl = '';
        }
      }

      const nextProxyMode = partial.proxyMode !== undefined ? partial.proxyMode : memoryConfig.proxyMode;
      if (!ALLOWED_MOCK_PROXY_MODES.has(nextProxyMode)) {
        return { ok: false, errorCode: 'INVALID_CONFIG', message: '代理模式仅支持 system、direct 或 custom' };
      }

      const checkedProxy = validateProxyUrl(
        partial.proxyUrl !== undefined ? String(partial.proxyUrl) : memoryConfig.proxyUrl,
      );
      if (!checkedProxy.ok) {
        return { ok: false, errorCode: 'INVALID_PROXY', message: checkedProxy.message };
      }
      if (nextProxyMode === 'custom' && !checkedProxy.value) {
        return { ok: false, errorCode: 'INVALID_PROXY', message: '自定义代理模式下必须填写代理地址' };
      }

      let nextTimeoutSec = memoryConfig.requestTimeoutSec;
      if (partial.requestTimeoutSec !== undefined) {
        nextTimeoutSec = Math.max(3, Math.min(30, Math.round(Number(partial.requestTimeoutSec) || memoryConfig.requestTimeoutSec)));
      } else if (partial.requestTimeoutMs !== undefined) {
        nextTimeoutSec = Math.max(3, Math.min(30, Math.round((Number(partial.requestTimeoutMs) || memoryConfig.requestTimeoutMs) / 1000)));
      }

      const nextDangerUndoDelaySec = partial.dangerUndoDelaySec !== undefined
        ? Math.max(0, Math.min(60, Math.round(Number(partial.dangerUndoDelaySec) || 0)))
        : (memoryConfig.dangerUndoDelaySec ?? 10);

      memoryConfig = {
        ...memoryConfig,
        ...partial,
        baseUrl: nextBaseUrl,
        proxyMode: nextProxyMode,
        proxyUrl: checkedProxy.value,
        requestTimeoutSec: nextTimeoutSec,
        requestTimeoutMs: nextTimeoutSec * 1000,
        refreshCooldownSec: Math.max(30, Math.min(3600, Math.round(partial.refreshCooldownSec ?? memoryConfig.refreshCooldownSec))),
        ddnsRefreshIntervalSec: Math.max(60, Math.min(86400, Math.round(partial.ddnsRefreshIntervalSec ?? memoryConfig.ddnsRefreshIntervalSec))),
        dangerUndoDelaySec: nextDangerUndoDelaySec,
      };
      writeLocalStorageJson(MOCK_STORAGE_CONFIG_KEY, { ...memoryConfig, apiToken: DEFAULT_MOCK_CONFIG.apiToken });
      return { ok: true, config: { ...memoryConfig } };
    },

    clearCache(): ClearCacheResult {
      memorySnapshot = null;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(MOCK_STORAGE_SNAPSHOT_KEY);
        }
      } catch {
        // 忽略清理异常
      }
      return { ok: true };
    },

    loadSnapshot(): CachedSnapshot | null {
      return memorySnapshot ? { ...memorySnapshot } : null;
    },

    async fetchSnapshot(options?: FetchSnapshotOptions): Promise<FetchSnapshotResult> {
      const startedAt = Date.now();
      if (!memoryConfig.baseUrl || !memoryConfig.apiToken) {
        return {
          ok: false,
          notModified: false,
          snapshot: memorySnapshot,
          latencyMs: 12,
          errorCode: 'CONFIG_MISSING',
          message: '请先配置面板地址与 API Token',
          warnings: [],
        };
      }

      const now = Date.now();
      const baseSnap = memorySnapshot ? { ...memorySnapshot } : buildMockSnapshot(now);
      const fresh: CachedSnapshot = {
        ...baseSnap,
        sourceBaseUrl: memoryConfig.baseUrl,
        fetchedAt: now,
        ddnsFetchedAt: options?.includeDdns === false ? baseSnap.ddnsFetchedAt : now,
        meta: {
          ...baseSnap.meta,
          total: baseSnap.rawServers.length,
        },
      };
      memorySnapshot = fresh;
      persistSnapshot();

      const routeLabel = memoryConfig.proxyMode === 'custom' && memoryConfig.proxyUrl
        ? `自定义代理 ${(validateProxyUrl(memoryConfig.proxyUrl) as { ok: true; sanitized: string }).sanitized || memoryConfig.proxyUrl}`
        : '直连';
      const tokenMeta = currentTokenMeta();

      return {
        ok: true,
        notModified: false,
        snapshot: { ...fresh },
        latencyMs: Math.max(8, Date.now() - startedAt),
        routeLabel,
        tokenMeta,
        warnings: [],
      };
    },

    cancelTestConnection(): boolean {
      if (!activeMockTestCancel) return false;
      const fn = activeMockTestCancel;
      activeMockTestCancel = null;
      fn();
      return true;
    },

    async testConnection(candidate: TestConnectionCandidate): Promise<TestConnectionResult> {
      if (activeMockTestCancel) {
        activeMockTestCancel();
        activeMockTestCancel = null;
      }
      if (!candidate.baseUrl.trim() || !candidate.apiToken.trim()) {
        return {
          ok: false,
          latencyMs: 5,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'CONFIG_MISSING',
          message: '面板地址与 API Token 均为必填项',
        };
      }
      try {
        const parsed = new URL(candidate.baseUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return {
            ok: false,
            latencyMs: 5,
            serverCount: 0,
            onlineCount: 0,
            errorCode: 'INVALID_URL',
            message: '面板地址仅支持 http:// 或 https:// 协议',
          };
        }
      } catch {
        return {
          ok: false,
          latencyMs: 5,
          serverCount: 0,
          onlineCount: 0,
          errorCode: 'INVALID_URL',
          message: '面板地址格式无效',
        };
      }

      const mode = candidate.proxyMode ?? memoryConfig.proxyMode;
      const rawProxy = candidate.proxyUrl ?? memoryConfig.proxyUrl;
      let routeLabel = '直连';
      if (mode === 'custom') {
        const checked = validateProxyUrl(rawProxy);
        if (!checked.ok || !checked.value) {
          return {
            ok: false,
            latencyMs: 5,
            serverCount: 0,
            onlineCount: 0,
            errorCode: 'INVALID_PROXY',
            message: checked.ok ? '自定义代理模式下必须填写代理地址' : checked.message,
          };
        }
        routeLabel = `自定义代理 ${checked.sanitized}`;
      }

      const snap = ensureSnapshot();
      const onlineCount = snap.rawServers.filter((s) => Boolean(s.is_online)).length;
      const tokenMeta = currentTokenMeta(candidate.apiToken);
      return {
        ok: true,
        latencyMs: 36,
        serverCount: snap.rawServers.length,
        onlineCount,
        errorCode: null,
        routeLabel,
        tokenMeta,
        message: `Mock 连接成功，共发现 ${snap.rawServers.length} 台服务器（在线 ${onlineCount} 台）`,
      };
    },

    copyText(text: string): boolean {
      memoryClipboardText = String(text ?? '');
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(memoryClipboardText).catch(() => {});
        return true;
      }
      return true;
    },

    readClipboardText(): string {
      if (typeof window !== 'undefined' && typeof window.__CFSM_MOCK_CLIPBOARD__ === 'string') {
        return window.__CFSM_MOCK_CLIPBOARD__;
      }
      return memoryClipboardText;
    },

    openExternal(url: string): OpenExternalResult {
      try {
        const parsed = new URL(String(url ?? '').trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, errorCode: 'INVALID_URL', message: '仅允许打开 http:// 或 https:// 协议链接' };
        }
        if (typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
        }
        return { ok: true, url: parsed.toString() };
      } catch {
        return { ok: false, errorCode: 'INVALID_URL', message: '链接地址格式无效' };
      }
    },

    async openSshTerminal(target: SshTarget): Promise<OpenSshResult> {
      const command = formatSshCommand(target);
      if (!command) {
        return {
          ok: false,
          launched: false,
          copied: false,
          command: '',
          errorCode: 'INVALID_SSH_TARGET',
          message: 'SSH 别名与主机地址不能同时为空',
        };
      }
      this.copyText(command);
      return {
        ok: true,
        launched: false,
        copied: true,
        command,
        message: '预览模式已复制 SSH 命令到剪贴板',
      };
    },

    async probeTokenMeta(input?: Partial<PluginConfig>): Promise<BridgeResult<TokenMeta>> {
      const meta = currentTokenMeta(input?.apiToken);
      return {
        ok: true,
        data: meta,
        httpStatus: 200,
        latencyMs: 18,
        routeLabel: '直连',
        tokenMeta: meta,
      };
    },

    async getServerDetail(serverId: string): Promise<BridgeResult<ServerDetailData>> {
      const cleanId = String(serverId ?? '').trim();
      if (!cleanId) {
        return { ok: false, code: 'VALIDATION_ERROR', errorCode: 'VALIDATION_ERROR', message: '节点 ID 不能为空' };
      }
      const snap = ensureSnapshot();
      const server = snap.rawServers.find((item) => String(item.id) === cleanId);
      if (!server) {
        return { ok: false, code: 'NOT_FOUND', errorCode: 'NOT_FOUND', httpStatus: 404, message: '未找到指定节点' };
      }
      const ddns = snap.ddnsItems.find((item) => String(item.server_id ?? '') === cleanId) || null;
      const assetMeta = (server.asset_meta && typeof server.asset_meta === 'object'
        ? (server.asset_meta as Record<string, unknown>)
        : null);
      const probeHealth = (server.probe_health && typeof server.probe_health === 'object'
        ? (server.probe_health as Record<string, unknown>)
        : null);
      return {
        ok: true,
        data: {
          server: { ...server },
          asset_meta: assetMeta ? { ...assetMeta } : null,
          ddns: ddns ? { ...ddns } : null,
          probe_health: probeHealth ? { ...probeHealth } : null,
          ddnsSource: ddns ? 'server_detail' : 'none',
        },
        httpStatus: 200,
        latencyMs: 14,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async createServer(
      payload: ServerCreatePayload,
    ): Promise<BridgeResult<{ server: RawCfsmServer; installCommand?: AgentCommandResult | null }>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const checked = validateServerCreate(payload);
      if (!checked.ok || !checked.value) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          errorCode: 'VALIDATION_ERROR',
          message: checked.firstError || '新增节点参数无效',
          details: checked.errors,
        };
      }

      const snap = ensureSnapshot();
      const val = checked.value;
      mockIdCounter += 1;
      const newId = `11111111-1111-4111-8111-${String(mockIdCounter).padStart(12, '0')}`;
      const newServer: RawCfsmServer = {
        id: newId,
        name: val.name,
        server_group: val.server_group || '',
        region: val.region || '',
        tags: Array.isArray(val.tags) ? val.tags.join(',') : (val.tags || ''),
        note: val.note || '',
        is_online: false,
        is_hidden: val.is_hidden ? '1' : '0',
        offline_notify_disabled: val.offline_notify_disabled ? '1' : '0',
        sort_order: snap.rawServers.length + 1,
        last_updated: 0,
        cpu: 0,
        cpu_cores: 0,
        ram_used: 0,
        ram_total: 0,
        disk_used: 0,
        disk_total: 0,
        net_in_speed: 0,
        net_out_speed: 0,
        price: val.price !== undefined && val.price !== null ? String(val.price) : '',
        currency: val.currency || '$',
        billing_cycle: val.billing_cycle || 'month',
        expire_date: val.expire_date || '',
        auto_renewal: val.auto_renewal ? '1' : '0',
        traffic_limit: val.traffic_limit !== undefined && val.traffic_limit !== null ? String(val.traffic_limit) : '',
        traffic_calc_type: val.traffic_calc_type || 'total',
        reset_day: val.reset_day ?? 1,
        traffic_overage_action: val.traffic_overage_action || 'none',
        traffic_throttle_kbps: val.traffic_throttle_kbps ?? null,
        ip_v4: '',
        ip_v4_address: '',
        ip_v6: '',
        ip_v6_address: '',
        asset_meta: val.asset_meta ? { ...val.asset_meta } : {},
      };

      snap.rawServers = [...snap.rawServers, newServer];
      snap.meta = { ...snap.meta, total: snap.rawServers.length };
      persistSnapshot();

      const installOpts: ServerInstallOptions = val.install_options || {};
      const installCommand = val.include_install_command !== false
        ? buildMockAgentCommand(memoryConfig.baseUrl, {
            mode: 'install',
            target_os: installOpts.target_os || 'linux',
            serverId: newId,
            install_mode: installOpts.install_mode,
            gh_proxy: installOpts.gh_proxy,
            version: installOpts.version,
            auto_update: installOpts.auto_update,
          })
        : null;

      return {
        ok: true,
        data: { server: { ...newServer }, installCommand },
        httpStatus: 201,
        latencyMs: 24,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async updateServer(
      serverId: string,
      patch: ServerPatchPayload,
    ): Promise<BridgeResult<{ server: RawCfsmServer }>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const cleanId = String(serverId ?? '').trim();
      if (!cleanId) {
        return { ok: false, code: 'VALIDATION_ERROR', errorCode: 'VALIDATION_ERROR', message: '节点 ID 不能为空' };
      }
      const checked = validateServerPatch(patch);
      if (!checked.ok || !checked.value) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          errorCode: 'VALIDATION_ERROR',
          message: checked.firstError || '节点编辑参数无效',
          details: checked.errors,
        };
      }

      const snap = ensureSnapshot();
      const idx = snap.rawServers.findIndex((item) => String(item.id) === cleanId);
      if (idx === -1) {
        return { ok: false, code: 'NOT_FOUND', errorCode: 'NOT_FOUND', httpStatus: 404, message: '未找到指定节点' };
      }

      const existing = snap.rawServers[idx];
      const nextVal = checked.value;
      const merged: RawCfsmServer = { ...existing, ...nextVal };

      // 处理标签集合合并
      const existingTags = String(existing.tags ?? '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      let nextTags = nextVal.tags !== undefined
        ? (Array.isArray(nextVal.tags) ? nextVal.tags : String(nextVal.tags).split(',').map((t) => t.trim()).filter(Boolean))
        : existingTags;
      if (Array.isArray(nextVal.add_tags)) {
        for (const t of nextVal.add_tags) {
          if (!nextTags.includes(t)) nextTags.push(t);
        }
      }
      if (Array.isArray(nextVal.remove_tags)) {
        const rmSet = new Set(nextVal.remove_tags);
        nextTags = nextTags.filter((t) => !rmSet.has(t));
      }
      merged.tags = nextTags.join(',');
      delete merged.add_tags;
      delete merged.remove_tags;

      if (nextVal.is_hidden !== undefined) merged.is_hidden = nextVal.is_hidden ? '1' : '0';
      if (nextVal.auto_renewal !== undefined) merged.auto_renewal = nextVal.auto_renewal ? '1' : '0';

      if (nextVal.asset_meta) {
        const prevMeta = (existing.asset_meta && typeof existing.asset_meta === 'object'
          ? (existing.asset_meta as Record<string, unknown>)
          : {});
        const prevExtra = (prevMeta.extra && typeof prevMeta.extra === 'object'
          ? (prevMeta.extra as Record<string, unknown>)
          : {});
        const nextAsset: Record<string, unknown> = { ...prevMeta, ...nextVal.asset_meta };
        if (nextVal.asset_meta.extra !== undefined) {
          nextAsset.extra = nextVal.asset_meta.replace_extra
            ? nextVal.asset_meta.extra
            : { ...prevExtra, ...(nextVal.asset_meta.extra || {}) };
        }
        delete nextAsset.replace_extra;
        merged.asset_meta = nextAsset;
      }

      snap.rawServers = snap.rawServers.map((item, i) => (i === idx ? merged : item));
      persistSnapshot();

      return {
        ok: true,
        data: { server: { ...merged } },
        httpStatus: 200,
        latencyMs: 22,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async deleteServer(
      serverId: string,
      confirm: true,
    ): Promise<BridgeResult<{ deletedId: string }>> {
      if (confirm !== true) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          errorCode: 'VALIDATION_ERROR',
          message: '删除节点必须显式确认（confirm === true）',
        };
      }
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const cleanId = String(serverId ?? '').trim();
      const snap = ensureSnapshot();
      const exists = snap.rawServers.some((item) => String(item.id) === cleanId);
      if (!exists) {
        return { ok: false, code: 'NOT_FOUND', errorCode: 'NOT_FOUND', httpStatus: 404, message: '未找到指定节点' };
      }

      snap.rawServers = snap.rawServers.filter((item) => String(item.id) !== cleanId);
      snap.ddnsItems = snap.ddnsItems.filter((item) => String(item.server_id ?? '') !== cleanId);
      snap.meta = { ...snap.meta, total: snap.rawServers.length };
      persistSnapshot();

      return {
        ok: true,
        data: { deletedId: cleanId },
        httpStatus: 200,
        latencyMs: 20,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async reorderServers(orderedIds: string[]): Promise<BridgeResult<{ orderedIds: string[] }>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
        return { ok: false, code: 'VALIDATION_ERROR', errorCode: 'VALIDATION_ERROR', message: '排序节点 ID 列表不能为空' };
      }
      const snap = ensureSnapshot();
      const orderMap = new Map<string, number>();
      orderedIds.forEach((id, idx) => orderMap.set(String(id), idx + 1));

      snap.rawServers = snap.rawServers
        .map((srv) => {
          const id = String(srv.id);
          const nextOrder = orderMap.get(id);
          return nextOrder !== undefined ? { ...srv, sort_order: nextOrder } : srv;
        })
        .sort((a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999));
      persistSnapshot();

      return {
        ok: true,
        data: { orderedIds: [...orderedIds] },
        httpStatus: 200,
        latencyMs: 18,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async getAgentCommand(
      serverId: string,
      options: AgentCommandOptions,
    ): Promise<BridgeResult<AgentCommandResult>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const cleanId = String(serverId ?? '').trim();
      if (!cleanId) {
        return { ok: false, code: 'VALIDATION_ERROR', errorCode: 'VALIDATION_ERROR', message: '节点 ID 不能为空' };
      }
      const cmd = buildMockAgentCommand(options.host || memoryConfig.baseUrl, {
        mode: options.mode,
        target_os: options.target_os,
        serverId: cleanId,
        install_mode: options.install_mode,
        gh_proxy: options.gh_proxy,
        version: options.version,
        auto_update: options.auto_update,
      });
      return {
        ok: true,
        data: cmd,
        httpStatus: 200,
        latencyMs: 15,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async getAutoDiscoveryCommand(
      options: AutoDiscoveryCommandOptions,
    ): Promise<BridgeResult<AgentCommandResult>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const cmd = buildMockAgentCommand(options.host || memoryConfig.baseUrl, {
        mode: 'install',
        target_os: options.target_os,
        install_mode: options.install_mode,
        gh_proxy: options.gh_proxy,
        version: options.version,
        auto_update: options.auto_update,
        name: options.name,
        autoDiscovery: true,
      });
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mockAutoDiscovery') === '0') {
        cmd.autoDiscoveryEnabled = false;
      }
      return {
        ok: true,
        data: cmd,
        httpStatus: 200,
        latencyMs: 15,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async updateServerDdns(
      serverId: string,
      payload: DdnsUpdatePayload,
    ): Promise<BridgeResult<{ ddns: RawDdnsItem }>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const cleanId = String(serverId ?? '').trim();
      if (!cleanId) {
        return { ok: false, code: 'VALIDATION_ERROR', errorCode: 'VALIDATION_ERROR', message: '节点 ID 不能为空' };
      }
      const checked = validateDdnsConfig(payload);
      if (!checked.ok || !checked.value) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          errorCode: 'VALIDATION_ERROR',
          message: checked.firstError || 'DDNS 配置无效',
          details: checked.errors,
        };
      }

      const snap = ensureSnapshot();
      const srv = snap.rawServers.find((item) => String(item.id) === cleanId);
      if (!srv) {
        return { ok: false, code: 'NOT_FOUND', errorCode: 'NOT_FOUND', httpStatus: 404, message: '未找到指定节点' };
      }

      const val = checked.value;
      const prev = snap.ddnsItems.find((item) => String(item.server_id ?? '') === cleanId) || {};
      const nextDdns: RawDdnsItem = {
        ...prev,
        server_id: cleanId,
        server_name: String(srv.name || ''),
        server_group: String(srv.server_group || ''),
        current_ipv4: String(srv.ip_v4_address || ''),
        current_ipv6: String(srv.ip_v6_address || ''),
        enabled: val.enabled,
        domain: val.domains.join(','),
        domains: [...val.domains],
        record_types: val.record_types,
        proxied: val.proxied,
        ttl: val.ttl,
        zone_id: val.zone_id || String(prev.zone_id || 'zone_demo_001'),
        last_status: prev.last_status || 'pending',
        last_error: '',
      };

      const exists = snap.ddnsItems.some((item) => String(item.server_id ?? '') === cleanId);
      snap.ddnsItems = exists
        ? snap.ddnsItems.map((item) => (String(item.server_id ?? '') === cleanId ? nextDdns : item))
        : [...snap.ddnsItems, nextDdns];
      persistSnapshot();

      return {
        ok: true,
        data: { ddns: { ...nextDdns } },
        httpStatus: 200,
        latencyMs: 20,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },

    async syncDdns(payload?: DdnsSyncPayload): Promise<BridgeResult<DdnsSyncResult>> {
      const blocked = requireWriteAccess();
      if (blocked) return blocked;

      const snap = ensureSnapshot();
      const targetId = payload?.serverId ? String(payload.serverId).trim() : '';
      const now = Date.now();
      const items: DdnsSyncItemResult[] = [];
      let changedCount = 0;
      let skippedCount = 0;

      snap.ddnsItems = snap.ddnsItems.map((entry) => {
        const sid = String(entry.server_id ?? '');
        if (targetId && sid !== targetId) return entry;
        if (!entry.enabled) {
          skippedCount += 1;
          items.push({ server_id: sid, server_name: String(entry.server_name || ''), status: 'skipped', changed: false });
          return entry;
        }
        const drifted = Boolean(entry.ip_drifted) || Boolean(payload?.force);
        if (drifted) changedCount += 1;
        else skippedCount += 1;
        items.push({
          server_id: sid,
          server_name: String(entry.server_name || ''),
          status: drifted ? 'updated' : 'unchanged',
          changed: drifted,
          domains: Array.isArray(entry.domains) ? entry.domains.map(String) : [],
          ipv4: String(entry.current_ipv4 || ''),
          ipv6: String(entry.current_ipv6 || ''),
        });
        return {
          ...entry,
          last_synced_ipv4: entry.current_ipv4,
          last_synced_ipv6: entry.current_ipv6,
          last_synced_at: now,
          last_trigger: 'manual',
          last_status: drifted ? 'ok' : 'unchanged',
          last_error: '',
          ip_drifted: false,
        };
      });
      persistSnapshot();

      return {
        ok: true,
        data: {
          syncedCount: items.length,
          changedCount,
          failedCount: 0,
          skippedCount,
          items,
        },
        httpStatus: 200,
        latencyMs: 32,
        routeLabel: '直连',
        tokenMeta: currentTokenMeta(),
      };
    },
  };
}

let mockBridgeSingleton: CfsmBridge | null = null;

export function isMockBridge(): boolean {
  return typeof window === 'undefined' ||
    (!window.cfsmBridge && typeof window.utools === 'undefined' && !window.__cfsmPreloadError);
}

export function getBridge(): CfsmBridge {
  if (typeof window !== 'undefined' && window.cfsmBridge) {
    return window.cfsmBridge;
  }
  if (!isMockBridge()) throw new Error('Preload 桥接未加载');
  if (!mockBridgeSingleton) {
    mockBridgeSingleton = createMockBridge();
  }
  return mockBridgeSingleton;
}
