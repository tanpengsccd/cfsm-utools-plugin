import type {
  AssetMetaSummary,
  CachedSnapshot,
  DdnsInfo,
  FleetStats,
  ProbeDegradedReason,
  ServerCardItem,
  ThreeNetPing,
  ThreeNetProbeSlot,
  TrafficCalcType,
  TrafficOverageAction,
} from '../types/cfsm';
import { parseBootTimeToUptimeSec } from './format';

export const ONLINE_THRESHOLD_MS = 300_000;
const GB_BYTES = 1024 * 1024 * 1024;

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RawRecord)
    : null;
}

function asString(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;
  return String(value).trim();
}

function asNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || value === false || value === 'false') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function asBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value ?? '').trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes';
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Number(value.toFixed(1))));
}

function toRealIp(value: unknown): string {
  const raw = asString(value);
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower === '0' || lower === '1' || lower === 'false' || lower === 'true' || lower === 'null' || lower === 'undefined') {
    return '';
  }
  return raw;
}

function parseTags(rawTags: unknown): string[] {
  if (Array.isArray(rawTags)) {
    return rawTags
      .map((item) => asString(item))
      .filter(Boolean);
  }
  return asString(rawTags)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseLoadAvg(rawLoad: unknown): { values: [number, number, number]; text: string } {
  if (Array.isArray(rawLoad)) {
    const a = asNumber(rawLoad[0], 0);
    const b = asNumber(rawLoad[1], 0);
    const c = asNumber(rawLoad[2], 0);
    return {
      values: [a, b, c],
      text: `${a.toFixed(2)} ${b.toFixed(2)} ${c.toFixed(2)}`,
    };
  }
  const text = asString(rawLoad);
  if (!text) {
    return { values: [0, 0, 0], text: '0.00 0.00 0.00' };
  }
  const parts = text.split(/[\s,]+/).filter(Boolean);
  const a = asNumber(parts[0], 0);
  const b = asNumber(parts[1], 0);
  const c = asNumber(parts[2], 0);
  return {
    values: [a, b, c],
    text: `${a.toFixed(2)} ${b.toFixed(2)} ${c.toFixed(2)}`,
  };
}

function normalizeTimestampMs(value: unknown): number {
  const ts = asNumber(value, 0);
  if (ts <= 0) return 0;
  return ts < 1e11 ? ts * 1000 : ts;
}

function computeDaysUntilExpire(expireDate: string, nowMs: number): number | null {
  const match = expireDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const targetMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    23,
    59,
    59,
  );
  if (!Number.isFinite(targetMs)) return null;
  return Math.ceil((targetMs - nowMs) / 86_400_000);
}

function normalizeTrafficCalcType(raw: unknown): TrafficCalcType {
  const val = asString(raw).toLowerCase();
  if (val === 'in') return 'dl';
  if (val === 'out') return 'ul';
  if (val === 'dl' || val === 'ul' || val === 'max') return val;
  return 'total';
}

function normalizeTrafficOverageAction(raw: unknown): TrafficOverageAction {
  const val = asString(raw).toLowerCase();
  if (val === 'stop') return 'shutdown';
  if (val === 'throttle' || val === 'shutdown') return val;
  return 'none';
}

function computeTrafficUsedBytes(rx: number, tx: number, calcType: TrafficCalcType): number {
  switch (calcType) {
    case 'dl':
      return rx;
    case 'ul':
      return tx;
    case 'max':
      return Math.max(rx, tx);
    default:
      return rx + tx;
  }
}

function normalizeProbeSlot(
  key: 'ct' | 'cu' | 'cm' | 'bd',
  label: string,
  rawPing: unknown,
  rawLoss: unknown,
  configFlag: unknown,
): ThreeNetProbeSlot {
  const disabled =
    configFlag === 0 ||
    configFlag === '0' ||
    rawPing === false ||
    rawPing === 'false' ||
    rawLoss === false ||
    rawLoss === 'false';

  if (disabled) {
    return { key, label, pingMs: null, lossPercent: null, disabled: true, timeout: false };
  }

  const pingNum = asNullableNumber(rawPing);
  const lossNum = asNullableNumber(rawLoss);
  const timeout =
    (pingNum !== null && pingNum <= 0) ||
    (pingNum === null && lossNum !== null && lossNum >= 100);

  return {
    key,
    label,
    pingMs: pingNum !== null && pingNum > 0 ? Number(pingNum.toFixed(1)) : null,
    lossPercent: lossNum !== null ? Number(lossNum.toFixed(1)) : null,
    disabled: false,
    timeout,
  };
}

function normalizeThreeNet(raw: RawRecord): ThreeNetPing {
  const nested = asRecord(raw.three_net) || asRecord(raw.threeNet);
  const readField = (key: string, nestedKey: string) => {
    if (Object.prototype.hasOwnProperty.call(raw, key)) return raw[key];
    const nestedSlot = nested ? asRecord(nested[nestedKey]) : null;
    if (nestedSlot) {
      return key.startsWith('ping_') ? (nestedSlot.ping ?? nestedSlot.pingMs) : (nestedSlot.loss ?? nestedSlot.lossPercent);
    }
    return undefined;
  };

  const ct = normalizeProbeSlot('ct', '电信', readField('ping_ct', 'ct'), readField('loss_ct', 'ct'), raw.custom_ct);
  const cu = normalizeProbeSlot('cu', '联通', readField('ping_cu', 'cu'), readField('loss_cu', 'cu'), raw.custom_cu);
  const cm = normalizeProbeSlot('cm', '移动', readField('ping_cm', 'cm'), readField('loss_cm', 'cm'), raw.custom_cm);
  const bd = normalizeProbeSlot('bd', 'BGP', readField('ping_bd', 'bd'), readField('loss_bd', 'bd'), raw.custom_bd);

  const slots = [ct, cu, cm, bd];
  const validPings = slots
    .filter((s) => !s.disabled && !s.timeout && s.pingMs !== null)
    .map((s) => s.pingMs as number);

  const minPingMs = validPings.length > 0 ? Math.min(...validPings) : null;
  const avgPingMs = validPings.length > 0
    ? Number((validPings.reduce((sum, p) => sum + p, 0) / validPings.length).toFixed(1))
    : null;

  const probeHealth = asRecord(raw.probe_health);
  const hasTimeout = probeHealth && typeof probeHealth.has_timeout === 'boolean'
    ? probeHealth.has_timeout
    : slots.some((s) => !s.disabled && s.timeout);
  const hasHighLoss = probeHealth && typeof probeHealth.has_high_loss === 'boolean'
    ? probeHealth.has_high_loss
    : slots.some((s) => !s.disabled && s.lossPercent !== null && s.lossPercent > 50);

  return {
    ct,
    cu,
    cm,
    bd,
    minPingMs,
    avgPingMs,
    hasTimeout,
    hasHighLoss,
  };
}

function normalizeAssetMeta(rawMeta: unknown): AssetMetaSummary {
  const meta = asRecord(rawMeta);
  const port = asNumber(meta?.ssh_port ?? meta?.sshPort, 22);
  const validPort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 22;

  return {
    provider: asString(meta?.provider),
    instanceId: asString(meta?.instance_id ?? meta?.instanceId),
    sshAlias: asString(meta?.ssh_alias ?? meta?.sshAlias),
    sshHost: asString(meta?.ssh_host ?? meta?.sshHost),
    sshPort: validPort,
    sshUser: asString(meta?.ssh_user ?? meta?.sshUser),
    panelUrl: asString(meta?.panel_url ?? meta?.panelUrl),
    renewalUrl: asString(meta?.renewal_url ?? meta?.renewalUrl),
    purpose: asString(meta?.purpose),
  };
}

function parseDomainList(domainsVal: unknown, domainStrVal: unknown): string[] {
  if (Array.isArray(domainsVal) && domainsVal.length > 0) {
    return domainsVal.map((d) => asString(d).toLowerCase()).filter(Boolean);
  }
  return asString(domainStrVal)
    .split(/[\s,;]+/)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

export function normalizeDdnsInfo(rawDdns: unknown): DdnsInfo | null {
  const src = asRecord(rawDdns);
  if (!src) return null;

  const domains = parseDomainList(src.domains, src.domain);
  const enabled = asBool(src.enabled);
  const domain = asString(src.domain) || domains.join(',');

  // 若服务端下发了空占位 DDNS 条目（未启用且无域名），视为未配置 DDNS
  if (!enabled && domains.length === 0 && !domain) {
    return null;
  }

  const rawRecordTypes = asString(src.record_types ?? src.recordTypes, 'both');
  const recordTypes: 'A' | 'AAAA' | 'both' =
    rawRecordTypes === 'A' || rawRecordTypes === 'AAAA' ? rawRecordTypes : 'both';

  return {
    enabled,
    domain,
    domains,
    recordTypes,
    proxied: asBool(src.proxied),
    ttl: asNumber(src.ttl, 1),
    zoneId: asString(src.zone_id ?? src.zoneId),
    lastSyncedIpv4: toRealIp(src.last_synced_ipv4 ?? src.lastSyncedIpv4),
    lastSyncedIpv6: toRealIp(src.last_synced_ipv6 ?? src.lastSyncedIpv6),
    lastSyncedAt: normalizeTimestampMs(src.last_synced_at ?? src.lastSyncedAt),
    lastTrigger: asString(src.last_trigger ?? src.lastTrigger),
    lastStatus: asString(src.last_status ?? src.lastStatus),
    lastError: asString(src.last_error ?? src.lastError),
    ipDrifted: asBool(src.ip_drifted ?? src.ipDrifted),
  };
}

export function normalizeServerItem(
  rawServer: RawRecord,
  ddnsByServerId?: Map<string, RawRecord>,
  nowMs = Date.now(),
): ServerCardItem {
  const id = asString(rawServer.id);
  const name = asString(rawServer.name) || id || '未命名节点';
  const group = asString(rawServer.server_group ?? rawServer.group, 'Default') || 'Default';
  const region = asString(rawServer.region).toUpperCase();
  const tags = parseTags(rawServer.tags);
  const note = asString(rawServer.note);
  const isHidden = asBool(rawServer.is_hidden ?? rawServer.isHidden);
  const sortOrder = asNumber(rawServer.sort_order ?? rawServer.sortOrder, 0);

  const lastUpdated = normalizeTimestampMs(rawServer.last_updated ?? rawServer.lastUpdated);

  // 在线判定：优先使用后端 is_online / status，缺失时按 300s 阈值兜底
  let isOnline: boolean;
  if (typeof rawServer.is_online === 'boolean') {
    isOnline = rawServer.is_online;
  } else if (typeof rawServer.isOnline === 'boolean') {
    isOnline = rawServer.isOnline;
  } else if (rawServer.status === 'online' || rawServer.status === 'offline') {
    isOnline = rawServer.status === 'online';
  } else {
    isOnline = lastUpdated > 0 && (nowMs - lastUpdated) < ONLINE_THRESHOLD_MS;
  }

  const ramUsedMb = Math.max(0, asNumber(rawServer.ram_used ?? rawServer.ramUsedMb, 0));
  const ramTotalMb = Math.max(0, asNumber(rawServer.ram_total ?? rawServer.ramTotalMb, 0));
  const hasExplicitRamPct =
    rawServer.ram_percent !== undefined || rawServer.ramPercent !== undefined;
  const ramPercent = ramTotalMb > 0
    ? clampPercent((ramUsedMb / ramTotalMb) * 100)
    : (hasExplicitRamPct ? clampPercent(asNumber(rawServer.ram_percent ?? rawServer.ramPercent, 0)) : 0);

  const swapUsedMb = Math.max(0, asNumber(rawServer.swap_used ?? rawServer.swapUsedMb, 0));
  const swapTotalMb = Math.max(0, asNumber(rawServer.swap_total ?? rawServer.swapTotalMb, 0));
  const swapPercent = swapTotalMb > 0 ? clampPercent((swapUsedMb / swapTotalMb) * 100) : 0;

  const diskUsedMb = Math.max(0, asNumber(rawServer.disk_used ?? rawServer.diskUsedMb, 0));
  const diskTotalMb = Math.max(0, asNumber(rawServer.disk_total ?? rawServer.diskTotalMb, 0));
  const hasExplicitDiskPct =
    rawServer.disk_percent !== undefined || rawServer.diskPercent !== undefined;
  const diskPercent = diskTotalMb > 0
    ? clampPercent((diskUsedMb / diskTotalMb) * 100)
    : (hasExplicitDiskPct ? clampPercent(asNumber(rawServer.disk_percent ?? rawServer.diskPercent, 0)) : 0);

  const isCompact =
    ramTotalMb === 0 &&
    diskTotalMb === 0 &&
    (hasExplicitRamPct || hasExplicitDiskPct);

  const cpuPercent = clampPercent(asNumber(rawServer.cpu ?? rawServer.cpuPercent, 0));
  const cpuCores = Math.max(0, Math.trunc(asNumber(rawServer.cpu_cores ?? rawServer.cpuCores, 0)));
  const cpuInfo = asString(rawServer.cpu_info ?? rawServer.cpuInfo);
  const parsedLoad = parseLoadAvg(rawServer.load_avg ?? rawServer.loadAvg);

  const netInSpeedBps = Math.max(0, asNumber(rawServer.net_in_speed ?? rawServer.netInSpeedBps, 0));
  const netOutSpeedBps = Math.max(0, asNumber(rawServer.net_out_speed ?? rawServer.netOutSpeedBps, 0));
  const netRxMonthlyBytes = Math.max(0, asNumber(rawServer.net_rx_monthly ?? rawServer.netRxMonthlyBytes, 0));
  const netTxMonthlyBytes = Math.max(0, asNumber(rawServer.net_tx_monthly ?? rawServer.netTxMonthlyBytes, 0));
  const trafficCalcType = normalizeTrafficCalcType(rawServer.traffic_calc_type ?? rawServer.trafficCalcType);

  const trafficLimitGb = Math.max(0, asNumber(rawServer.traffic_limit ?? rawServer.trafficLimitGb, 0));
  const trafficLimitBytes = rawServer.traffic_limit_bytes !== undefined
    ? Math.max(0, asNumber(rawServer.traffic_limit_bytes, 0))
    : (trafficLimitGb > 0 ? trafficLimitGb * GB_BYTES : 0);

  const trafficUsedBytes = rawServer.traffic_used_bytes !== undefined
    ? Math.max(0, asNumber(rawServer.traffic_used_bytes, 0))
    : computeTrafficUsedBytes(netRxMonthlyBytes, netTxMonthlyBytes, trafficCalcType);

  const explicitTrafficPct = asNullableNumber(rawServer.traffic_used_percent ?? rawServer.trafficUsedPercent);
  const trafficUsedPercent = explicitTrafficPct !== null
    ? Number(Math.max(0, explicitTrafficPct).toFixed(2))
    : (trafficLimitBytes > 0 ? Number(((trafficUsedBytes / trafficLimitBytes) * 100).toFixed(2)) : null);

  const trafficExhausted = rawServer.traffic_exhausted !== undefined
    ? asBool(rawServer.traffic_exhausted)
    : Boolean(trafficLimitBytes > 0 && trafficUsedBytes >= trafficLimitBytes);
  const trafficAlertActive = asBool(rawServer.traffic_alert_active ?? rawServer.trafficAlertActive);
  const trafficOverageAction = normalizeTrafficOverageAction(
    rawServer.traffic_overage_action ?? rawServer.trafficOverageAction,
  );
  const trafficThrottleKbps = trafficOverageAction === 'throttle'
    ? asNullableNumber(rawServer.traffic_throttle_kbps ?? rawServer.trafficThrottleKbps)
    : null;
  const resetDay = Math.max(1, Math.min(31, Math.trunc(asNumber(rawServer.reset_day ?? rawServer.resetDay, 1))));

  const threeNet = normalizeThreeNet(rawServer);

  const probeHealth = asRecord(rawServer.probe_health);
  const rawReasons = Array.isArray(probeHealth?.degraded_reasons) ? probeHealth.degraded_reasons : [];
  const degradedReasons: ProbeDegradedReason[] = rawReasons
    .map((item) => asRecord(item))
    .filter((item): item is RawRecord => item !== null)
    .map((item) => ({
      code: asString(item.code),
      label: asString(item.label),
      detail: asString(item.detail),
    }))
    .filter((item) => Boolean(item.label || item.code));

  const degraded = probeHealth && typeof probeHealth.degraded === 'boolean'
    ? probeHealth.degraded
    : (typeof rawServer.degraded === 'boolean'
        ? rawServer.degraded
        : (isOnline && (threeNet.hasTimeout || threeNet.hasHighLoss)) ||
          (trafficExhausted && trafficOverageAction !== 'none'));

  const price = asString(rawServer.price);
  const parsedPrice = price ? Number.parseFloat(price) : Number.NaN;
  const priceNumeric = Number.isFinite(parsedPrice) ? parsedPrice : null;
  const currency = asString(rawServer.currency, '¥') || '¥';
  const billingCycle = asString(rawServer.billing_cycle ?? rawServer.billingCycle, 'month') || 'month';
  const expireDate = asString(rawServer.expire_date ?? rawServer.expireDate);
  const explicitDays = asNullableNumber(rawServer.days_until_expire ?? rawServer.daysUntilExpire);
  const daysUntilExpire = explicitDays !== null
    ? Math.trunc(explicitDays)
    : (expireDate ? computeDaysUntilExpire(expireDate, nowMs) : null);
  const autoRenewal = asBool(rawServer.auto_renewal ?? rawServer.autoRenewal);

  const ddnsRaw = rawServer.ddns ?? (ddnsByServerId ? ddnsByServerId.get(id) : undefined);
  const ddns = normalizeDdnsInfo(ddnsRaw);
  const ddnsRecord = asRecord(ddnsRaw);

  const ipv4 =
    toRealIp(rawServer.ip_v4_address) ||
    toRealIp(rawServer.ipv4) ||
    toRealIp(rawServer.ip_v4) ||
    toRealIp(ddnsRecord?.current_ipv4);

  const ipv6 =
    toRealIp(rawServer.ip_v6_address) ||
    toRealIp(rawServer.ipv6) ||
    toRealIp(rawServer.ip_v6) ||
    toRealIp(ddnsRecord?.current_ipv6);

  const bootTime = asString(rawServer.boot_time ?? rawServer.bootTime);
  const uptimeSec = parseBootTimeToUptimeSec(bootTime, nowMs);

  const assetMeta = normalizeAssetMeta(rawServer.asset_meta ?? rawServer.assetMeta);

  return {
    id,
    name,
    group,
    region,
    tags,
    note,
    isHidden,
    sortOrder,

    isOnline,
    status: isOnline ? 'online' : 'offline',
    lastUpdated,
    degraded,
    degradedReasons,

    cpuPercent,
    cpuCores,
    cpuInfo,
    loadAvg: parsedLoad.values,
    loadAvgText: parsedLoad.text,

    ramUsedMb,
    ramTotalMb,
    ramPercent,
    swapUsedMb,
    swapTotalMb,
    swapPercent,
    diskUsedMb,
    diskTotalMb,
    diskPercent,

    processes: Math.max(0, Math.trunc(asNumber(rawServer.processes, 0))),
    tcpConn: Math.max(0, Math.trunc(asNumber(rawServer.tcp_conn ?? rawServer.tcpConn, 0))),
    udpConn: Math.max(0, Math.trunc(asNumber(rawServer.udp_conn ?? rawServer.udpConn, 0))),

    netInSpeedBps,
    netOutSpeedBps,
    netRxMonthlyBytes,
    netTxMonthlyBytes,
    trafficUsedBytes,
    trafficLimitBytes,
    trafficLimitGb,
    trafficUsedPercent,
    trafficCalcType,
    trafficExhausted,
    trafficAlertActive,
    trafficOverageAction,
    trafficThrottleKbps,
    resetDay,

    threeNet,

    price,
    priceNumeric,
    currency,
    billingCycle,
    expireDate,
    daysUntilExpire,
    autoRenewal,

    ipv4,
    ipv6,
    os: asString(rawServer.os),
    arch: asString(rawServer.arch),
    kernelVersion: asString(rawServer.kernel_version ?? rawServer.kernelVersion),
    agentVersion: asString(rawServer.agent_version ?? rawServer.agentVersion),
    bootTime,
    uptimeSec,

    assetMeta,
    ddns,
    isCompact,
  };
}

export function normalizeServerList(
  rawServers: RawRecord[],
  ddnsItems: RawRecord[] = [],
  nowMs = Date.now(),
): ServerCardItem[] {
  const ddnsMap = new Map<string, RawRecord>();
  for (const item of ddnsItems) {
    const rec = asRecord(item);
    if (!rec) continue;
    const serverId = asString(rec.server_id ?? rec.serverId);
    if (serverId) {
      ddnsMap.set(serverId, rec);
    }
  }

  return (rawServers || [])
    .map((item) => asRecord(item))
    .filter((item): item is RawRecord => item !== null)
    .map((item) => normalizeServerItem(item, ddnsMap, nowMs));
}

export function normalizeSnapshot(
  snapshot: CachedSnapshot | null | undefined,
  nowMs = Date.now(),
): ServerCardItem[] {
  if (!snapshot || !Array.isArray(snapshot.rawServers)) {
    return [];
  }
  return normalizeServerList(snapshot.rawServers, snapshot.ddnsItems || [], nowMs);
}

export function isExpiringServer(server: ServerCardItem, withinDays = 30): boolean {
  return server.daysUntilExpire !== null && server.daysUntilExpire <= withinDays;
}

export function isHighTrafficServer(server: ServerCardItem, thresholdPercent = 85): boolean {
  return (
    server.trafficAlertActive ||
    server.trafficExhausted ||
    (server.trafficUsedPercent !== null && server.trafficUsedPercent >= thresholdPercent)
  );
}

export function isDriftedServer(server: ServerCardItem): boolean {
  return Boolean(server.ddns?.ipDrifted);
}

export function computeFleetStats(servers: ServerCardItem[]): FleetStats {
  const groups: Record<string, number> = {};
  let online = 0;
  let offline = 0;
  let hidden = 0;
  let expiring = 0;
  let highTraffic = 0;
  let drifted = 0;
  let degraded = 0;

  for (const server of servers) {
    const groupKey = server.group || 'Default';
    groups[groupKey] = (groups[groupKey] || 0) + 1;
    if (server.isHidden) hidden += 1;
    if (server.isOnline) online += 1;
    else offline += 1;
    if (isExpiringServer(server)) expiring += 1;
    if (isHighTrafficServer(server)) highTraffic += 1;
    if (isDriftedServer(server)) drifted += 1;
    if (server.degraded) degraded += 1;
  }

  return {
    total: servers.length,
    online,
    offline,
    hidden,
    expiring,
    highTraffic,
    drifted,
    degraded,
    groups,
  };
}
