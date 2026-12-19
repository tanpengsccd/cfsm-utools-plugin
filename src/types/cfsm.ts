/**
 * CF-Server-Monitor uTools 插件共享领域契约类型
 *
 * 字段与单位严格对齐 CF-Server-Monitor REST API v1（/api/v1/servers、/api/v1/ddns）：
 * - RAM / Swap / Disk：CFSM 原始单位为 MiB（字段名统一显式标注 Mb）
 * - 网速与月流量：Bytes/s 与 Bytes（字段名显式标注 Bps / Bytes）
 * - 延迟：ms（null 表示缺测，disabled 表示后台禁用，timeout 表示超时）
 */

export type BridgeErrorCode =
  | 'CONFIG_MISSING'
  | 'INVALID_URL'
  | 'INVALID_CONFIG'
  | 'INVALID_PROXY'
  | 'AUTH_FAILED'
  | 'FORBIDDEN_READONLY'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'WAF_BLOCKED'
  | 'RATE_LIMITED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'STORAGE_ERROR'
  | 'INVALID_SSH_TARGET'
  | 'UNAVAILABLE';

export type TokenScope = 'read' | 'full' | 'unknown';
export type TokenMetaSource = 'header' | 'me' | 'mcp' | 'fallback_403' | 'unknown';

export interface TokenMeta {
  scope: TokenScope;
  source: TokenMetaSource;
  kind?: string | null;
  name?: string | null;
  tokenPrefix?: string | null;
  expiresAt?: string | null;
  canRead: boolean;
  canMutate: boolean;
  canManageCredentials: boolean;
  detectedAt: number;
}

export interface BridgeSuccess<T> {
  ok: true;
  data: T;
  httpStatus?: number;
  latencyMs?: number;
  routeLabel?: string;
  tokenMeta?: TokenMeta | null;
  warnings?: string[];
}

export interface BridgeFailure {
  ok: false;
  code: BridgeErrorCode;
  errorCode?: BridgeErrorCode;
  httpStatus?: number;
  message: string;
  latencyMs?: number;
  routeLabel?: string;
  tokenMeta?: TokenMeta | null;
  details?: unknown;
}

export type BridgeResult<T> = BridgeSuccess<T> | BridgeFailure;

export type RawCfsmServer = Record<string, unknown>;
export type RawDdnsItem = Record<string, unknown>;

export type ProxyMode = 'system' | 'direct' | 'custom';
export type SystemProxySource = 'env' | 'macos-scutil' | 'windows-reg' | 'none';

export interface SystemProxyInfo {
  detected: boolean;
  proxyUrl: string;
  protocol: string;
  source: SystemProxySource;
  summary: string;
}

export type DefaultActionKey =
  | 'details'
  | 'copy-ip'
  | 'copy-ssh'
  | 'open-ssh'
  | 'open-panel'
  | 'copy-ddns';

export type QuickFilterKey =
  | 'all'
  | 'online'
  | 'offline'
  | 'expiring'
  | 'high-traffic'
  | 'drifted';

export type SortKey =
  | 'smart'
  | 'name'
  | 'cpu'
  | 'ram'
  | 'traffic'
  | 'expire'
  | 'latency';

export type TrafficCalcType = 'total' | 'dl' | 'ul' | 'max';
export type TrafficOverageAction = 'none' | 'throttle' | 'shutdown';
export type BillingCycle =
  | 'month'
  | 'quarter'
  | 'half_year'
  | 'year'
  | 'two_years'
  | 'three_years'
  | 'four_years'
  | 'five_years';
export type ConnectionMode = 'auto' | 'http';
export type PingMode = 'tcp' | 'icmp';
export type CollectInterval = 0 | 1 | 2 | 5 | 10;
export type ReportInterval = 30 | 60 | 120 | 180;
export type WssReportInterval = 1 | 2 | 3 | 4 | 5;
export type AgentTargetOs = 'linux' | 'docker' | 'windows' | 'mac';
export type AgentInstallMode = 'current-user' | 'cfsm-user';
export type DdnsRecordTypes = 'A' | 'AAAA' | 'both';
export type PingLevel = 'disabled' | 'unknown' | 'good' | 'fair' | 'poor' | 'timeout';

export interface ThreeNetProbeSlot {
  key: 'ct' | 'cu' | 'cm' | 'bd';
  label: string;
  pingMs: number | null;
  lossPercent: number | null;
  disabled: boolean;
  timeout: boolean;
}

export interface ThreeNetPing {
  ct: ThreeNetProbeSlot;
  cu: ThreeNetProbeSlot;
  cm: ThreeNetProbeSlot;
  bd: ThreeNetProbeSlot;
  minPingMs: number | null;
  avgPingMs: number | null;
  hasTimeout: boolean;
  hasHighLoss: boolean;
}

export interface ProbeDegradedReason {
  code: string;
  label: string;
  detail: string;
}

export interface AssetMetaSummary {
  provider: string;
  instanceId: string;
  sshAlias: string;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  panelUrl: string;
  renewalUrl: string;
  purpose: string;
}

export interface DdnsInfo {
  enabled: boolean;
  domain: string;
  domains: string[];
  recordTypes: 'A' | 'AAAA' | 'both';
  proxied: boolean;
  ttl: number;
  zoneId: string;
  lastSyncedIpv4: string;
  lastSyncedIpv6: string;
  lastSyncedAt: number;
  lastTrigger: string;
  lastStatus: string;
  lastError: string;
  ipDrifted: boolean;
}

export interface ServerCardItem {
  id: string;
  name: string;
  group: string;
  region: string;
  tags: string[];
  note: string;
  isHidden: boolean;
  sortOrder: number;

  isOnline: boolean;
  status: 'online' | 'offline';
  lastUpdated: number;
  degraded: boolean;
  degradedReasons: ProbeDegradedReason[];

  cpuPercent: number;
  cpuCores: number;
  cpuInfo: string;
  loadAvg: [number, number, number];
  loadAvgText: string;

  ramUsedMb: number;
  ramTotalMb: number;
  ramPercent: number;
  swapUsedMb: number;
  swapTotalMb: number;
  swapPercent: number;
  diskUsedMb: number;
  diskTotalMb: number;
  diskPercent: number;

  processes: number;
  tcpConn: number;
  udpConn: number;

  netInSpeedBps: number;
  netOutSpeedBps: number;
  netRxMonthlyBytes: number;
  netTxMonthlyBytes: number;
  trafficUsedBytes: number;
  trafficLimitBytes: number;
  trafficLimitGb: number;
  trafficUsedPercent: number | null;
  trafficCalcType: TrafficCalcType;
  trafficExhausted: boolean;
  trafficAlertActive: boolean;
  trafficOverageAction: TrafficOverageAction;
  trafficThrottleKbps: number | null;
  resetDay: number;

  threeNet: ThreeNetPing;

  price: string;
  priceNumeric: number | null;
  currency: string;
  billingCycle: string;
  expireDate: string;
  daysUntilExpire: number | null;
  autoRenewal: boolean;

  ipv4: string;
  ipv6: string;
  os: string;
  arch: string;
  kernelVersion: string;
  agentVersion: string;
  bootTime: string;
  uptimeSec: number | null;

  assetMeta: AssetMetaSummary;
  ddns: DdnsInfo | null;
  isCompact: boolean;
}

export interface PluginConfig {
  baseUrl: string;
  apiToken: string;
  customUserAgent: string;
  refreshCooldownSec: number;
  ddnsRefreshIntervalSec: number;
  requestTimeoutMs: number;
  requestTimeoutSec: number;
  proxyMode: ProxyMode;
  proxyUrl: string;
  theme: 'system' | 'light' | 'dark';
  autoHideAfterAction: boolean;
  defaultAction: DefaultActionKey;
  showHiddenServers: boolean;
  preferredIpVersion: 'v4' | 'v6';
  compactCards: boolean;
  tokenScope?: TokenScope;
  tokenMeta?: TokenMeta | null;
  dangerUndoDelaySec?: number;
}

export interface CachedSnapshot {
  searchIndex?: unknown[];
  schemaVersion: number;
  sourceBaseUrl: string;
  fetchedAt: number;
  ddnsFetchedAt: number;
  etag: string;
  ddnsGlobalEnabled: boolean | null;
  rawServers: Record<string, unknown>[];
  ddnsItems: Record<string, unknown>[];
  meta: {
    total: number;
    compact: boolean;
    inlineDdns: boolean;
  };
}

export interface FetchSnapshotOptions {
  force?: boolean;
  includeDdns?: boolean;
}

export interface FetchSnapshotResult {
  ok: boolean;
  notModified: boolean;
  snapshot: CachedSnapshot | null;
  latencyMs: number;
  errorCode?: BridgeErrorCode;
  httpStatus?: number;
  message?: string;
  routeLabel?: string;
  tokenMeta?: TokenMeta | null;
  warnings: string[];
}

export interface TestConnectionCandidate {
  baseUrl: string;
  apiToken: string;
  customUserAgent?: string;
  requestTimeoutMs?: number;
  requestTimeoutSec?: number;
  proxyMode?: ProxyMode;
  proxyUrl?: string;
}

export interface TestConnectionResult {
  ok: boolean;
  latencyMs: number;
  serverCount: number;
  onlineCount: number;
  errorCode: BridgeErrorCode | null;
  httpStatus?: number;
  message: string;
  routeLabel?: string;
  tokenMeta?: TokenMeta | null;
}

export interface AssetMetaPatch {
  provider?: string | null;
  instance_id?: string | null;
  purpose?: string | null;
  ssh_alias?: string | null;
  ssh_host?: string | null;
  ssh_port?: number | null;
  ssh_user?: string | null;
  panel_url?: string | null;
  renewal_url?: string | null;
  extra?: Record<string, unknown> | null;
  replace_extra?: boolean;
}

export interface ServerInstallOptions {
  target_os?: AgentTargetOs;
  install_mode?: AgentInstallMode;
  gh_proxy?: string;
  version?: string;
  auto_update?: boolean;
  instance?: string;
  host?: string;
}

export interface ServerCreatePayload {
  name: string;
  server_group?: string;
  region?: string;
  tags?: string | string[];
  note?: string;
  is_hidden?: boolean | 0 | 1 | '0' | '1';
  offline_notify_disabled?: boolean | 0 | 1 | '0' | '1';
  price?: string | number | null;
  billing_cycle?: BillingCycle | string | null;
  auto_renewal?: boolean | 0 | 1 | '0' | '1';
  currency?: string | null;
  expire_date?: string | null;
  traffic_limit?: string | number | null;
  traffic_calc_type?: TrafficCalcType;
  traffic_alert_percent?: number | null;
  traffic_overage_action?: TrafficOverageAction;
  traffic_throttle_kbps?: number | null;
  reset_day?: number;
  asset_meta?: AssetMetaPatch;
  include_install_command?: boolean;
  install_options?: ServerInstallOptions;
}

export interface ServerPatchPayload {
  name?: string;
  server_group?: string;
  region?: string;
  tags?: string | string[];
  add_tags?: string[];
  remove_tags?: string[];
  note?: string;
  is_hidden?: boolean | 0 | 1 | '0' | '1';
  offline_notify_disabled?: boolean | 0 | 1 | '0' | '1';

  price?: string | number | null;
  billing_cycle?: BillingCycle | string | null;
  auto_renewal?: boolean | 0 | 1 | '0' | '1';
  currency?: string | null;
  expire_date?: string | null;

  traffic_limit?: string | number | null;
  traffic_calc_type?: TrafficCalcType;
  traffic_alert_percent?: number | null;
  traffic_overage_action?: TrafficOverageAction;
  traffic_throttle_kbps?: number | null;
  reset_day?: number;
  rx_correction?: number | null;
  tx_correction?: number | null;

  interface?: string | null;
  collect_interval?: CollectInterval | number;
  report_interval?: ReportInterval | number;
  wss_report_interval?: WssReportInterval | number;
  connection_mode?: ConnectionMode;
  ping_mode?: PingMode;
  auto_update?: boolean | 0 | 1 | '0' | '1';

  custom_ct?: string | null;
  custom_cu?: string | null;
  custom_cm?: string | null;
  custom_bd?: string | null;
  node_1?: string | null;
  node_2?: string | null;
  node_3?: string | null;
  node_4?: string | null;

  asset_meta?: AssetMetaPatch;
}

export interface ServerDetailData {
  server: RawCfsmServer;
  asset_meta: Record<string, unknown> | null;
  ddns: RawDdnsItem | null;
  probe_health: Record<string, unknown> | null;
  ddnsSource?: 'server_detail' | 'snapshot_fallback' | 'none';
}

export interface DdnsUpdatePayload {
  enabled: boolean;
  domains: string[];
  record_types: DdnsRecordTypes;
  proxied: boolean;
  ttl: number;
  zone_id?: string;
}

export interface DdnsSyncPayload {
  serverId?: string;
  force?: boolean;
}

export interface DdnsSyncItemResult {
  server_id: string;
  server_name?: string;
  status: string;
  changed?: boolean;
  domains?: string[];
  ipv4?: string;
  ipv6?: string;
  error?: string;
}

export interface DdnsSyncResult {
  syncedCount: number;
  changedCount: number;
  failedCount: number;
  skippedCount: number;
  items: DdnsSyncItemResult[];
  raw?: Record<string, unknown>;
}

export interface AgentCommandOptions {
  mode: 'install' | 'uninstall';
  target_os: AgentTargetOs;
  install_mode?: AgentInstallMode;
  gh_proxy?: string;
  version?: string;
  instance?: string;
  auto_update?: boolean;
  all?: boolean;
  host?: string;
}

export interface AutoDiscoveryCommandOptions {
  target_os: AgentTargetOs;
  install_mode?: AgentInstallMode;
  gh_proxy?: string;
  version?: string;
  instance?: string;
  name?: string;
  auto_update?: boolean;
  host?: string;
}

export interface AgentCommandResult {
  command: string;
  mode: string;
  targetOs: string;
  warnings?: string[];
  autoDiscoveryEnabled?: boolean;
}

export type SaveConfigResult =
  | { ok: true; config: PluginConfig }
  | { ok: false; errorCode: BridgeErrorCode; message: string };

export interface ClearCacheResult {
  ok: boolean;
  errorCode?: BridgeErrorCode;
  message?: string;
}

export type OpenExternalResult =
  | { ok: true; url: string }
  | { ok: false; errorCode: BridgeErrorCode; message: string };

export interface SshTarget {
  host?: string;
  port?: number;
  user?: string;
  alias?: string;
}

export interface OpenSshResult {
  ok: boolean;
  launched: boolean;
  copied: boolean;
  command: string;
  errorCode?: BridgeErrorCode;
  message: string;
}

export interface PlatformInfo {
  isMacOS: boolean;
  isWindows: boolean;
  isLinux: boolean;
  isDarkColors: boolean;
  isDev: boolean;
  localDataPath: string;
}

export interface FleetStats {
  total: number;
  online: number;
  offline: number;
  hidden: number;
  expiring: number;
  highTraffic: number;
  drifted: number;
  degraded: number;
  groups: Record<string, number>;
}
