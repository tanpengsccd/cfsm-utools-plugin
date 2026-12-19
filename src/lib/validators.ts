/**
 * CF-Server-Monitor uTools 插件纯 TypeScript 零依赖领域校验器
 *
 * 覆盖：
 * - 新增节点（validateServerCreate）
 * - 节点全字段编辑与 CMDB asset_meta（validateServerPatch / validateAssetMetaPatch）
 * - 单机 DDNS 规则与多 FQDN 解析（parseDdnsDomains / validateDdnsConfig）
 * - 剪贴板 Token 纯本地零网络候选检测（parseClipboardTokenCandidate / detectClipboardTokenCandidate）
 */

import type {
  AgentInstallMode,
  AgentTargetOs,
  AssetMetaPatch,
  BillingCycle,
  ConnectionMode,
  DdnsRecordTypes,
  DdnsUpdatePayload,
  PingMode,
  ServerCreatePayload,
  ServerInstallOptions,
  ServerPatchPayload,
  TrafficCalcType,
  TrafficOverageAction,
} from '../types/cfsm';

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: Record<string, string>;
  firstError?: string;
}

export interface ClipboardTokenCandidateResult {
  valid: boolean;
  token: string;
  reason?: string;
}

export const ALLOWED_BILLING_CYCLES = new Set<BillingCycle>([
  'month',
  'quarter',
  'half_year',
  'year',
  'two_years',
  'three_years',
  'four_years',
  'five_years',
]);

export const ALLOWED_TRAFFIC_CALC_TYPES = new Set<TrafficCalcType>(['total', 'ul', 'dl', 'max']);
export const ALLOWED_TRAFFIC_OVERAGE_ACTIONS = new Set<TrafficOverageAction>(['none', 'throttle', 'shutdown']);
export const ALLOWED_COLLECT_INTERVALS = new Set<number>([0, 1, 2, 5, 10]);
export const ALLOWED_REPORT_INTERVALS = new Set<number>([30, 60, 120, 180]);
export const ALLOWED_WSS_REPORT_INTERVALS = new Set<number>([1, 2, 3, 4, 5]);
export const ALLOWED_CONNECTION_MODES = new Set<ConnectionMode>(['auto', 'http']);
export const ALLOWED_PING_MODES = new Set<PingMode>(['tcp', 'icmp']);
export const ALLOWED_TARGET_OS = new Set<AgentTargetOs>(['linux', 'docker', 'windows', 'mac']);
export const ALLOWED_INSTALL_MODES = new Set<AgentInstallMode>(['current-user', 'cfsm-user']);
export const ALLOWED_DDNS_RECORD_TYPES = new Set<DdnsRecordTypes>(['A', 'AAAA', 'both']);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const DATE_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const REGION_RE = /^[A-Za-z0-9_-]{1,16}$/;
const SAFE_SSH_IDENTIFIER_RE = /^(?!-)[A-Za-z0-9._-]{1,64}$/;
const SHELL_META_RE = /[\s;|&$`()<>\\!\n\r\t'"`{}[\]*?~#]/;
const ZONE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const FQDN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FQDN_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const CFSM_TOKEN_RE = /^(?:cfsm_oat\.[A-Za-z0-9._-]{11,500}|cfsm_[A-Za-z0-9._-]{15,507})$/;
const MAX_EXTRA_JSON_BYTES = 16 * 1024;
const MAX_DDNS_DOMAINS = 20;
const MAX_TAGS = 12;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

function finalizeResult<T>(value: T, errors: Record<string, string>): ValidationResult<T> {
  const keys = Object.keys(errors);
  if (keys.length > 0) {
    return { ok: false, errors, firstError: errors[keys[0]] };
  }
  return { ok: true, value, errors: {} };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isObjectRecord(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidCalendarDate(ymd: string): boolean {
  const match = DATE_YMD_RE.exec(ymd);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function validateHttpUrl(raw: string, maxLen = 512): { ok: true; value: string } | { ok: false; message: string } {
  const text = raw.trim();
  if (!text) return { ok: true, value: '' };
  if (CONTROL_CHARS_RE.test(text)) {
    return { ok: false, message: 'URL 不能包含控制字符' };
  }
  if (text.length > maxLen) {
    return { ok: false, message: `URL 长度不能超过 ${maxLen} 个字符` };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, message: 'URL 格式无效，仅支持 http:// 或 https://' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: '仅允许 http:// 或 https:// 协议链接' };
  }
  if (!parsed.hostname) {
    return { ok: false, message: 'URL 缺少有效主机名' };
  }
  return { ok: true, value: parsed.toString() };
}

function normalizeTagsInput(
  raw: string | string[],
  fieldLabel: string,
): { ok: true; tags: string[] } | { ok: false; message: string } {
  const list = Array.isArray(raw)
    ? raw.map((item) => String(item ?? '').trim())
    : String(raw ?? '')
        .split(/[,，\n]+/)
        .map((item) => item.trim());

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const tag of list) {
    if (!tag) continue;
    if (CONTROL_CHARS_RE.test(tag)) {
      return { ok: false, message: `${fieldLabel}不能包含控制字符` };
    }
    if (tag.length > 32) {
      return { ok: false, message: `单个${fieldLabel}长度不能超过 32 个字符` };
    }
    if (!seen.has(tag)) {
      seen.add(tag);
      normalized.push(tag);
    }
  }
  if (normalized.length > MAX_TAGS) {
    return { ok: false, message: `${fieldLabel}最多不能超过 ${MAX_TAGS} 个` };
  }
  return { ok: true, tags: normalized };
}

export function parseAssetMetaExtra(
  raw: unknown,
): { ok: true; value: Record<string, unknown> | null } | { ok: false; message: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: null };
  }
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, message: '扩展元数据 extra 必须是合法 JSON 对象' };
    }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, message: '扩展元数据 extra 必须是 JSON 键值对对象（非数组或原始值）' };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(parsed);
  } catch {
    return { ok: false, message: '扩展元数据 extra 无法序列化为 JSON' };
  }
  if (utf8ByteLength(serialized) > MAX_EXTRA_JSON_BYTES) {
    return { ok: false, message: '扩展元数据 extra 序列化后体积不能超过 16KB' };
  }
  return { ok: true, value: parsed };
}

export function validateAssetMetaPatch(
  input: AssetMetaPatch | Record<string, unknown>,
): ValidationResult<AssetMetaPatch> {
  const errors: Record<string, string> = {};
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: { asset_meta: 'CMDB 资产元数据必须是对象' },
      firstError: 'CMDB 资产元数据必须是对象',
    };
  }

  const normalized: AssetMetaPatch = {};

  const checkShortString = (
    key: 'provider' | 'instance_id' | 'purpose',
    maxLen: number,
    label: string,
  ) => {
    if (!hasOwn(input, key) || input[key] === undefined) return;
    const raw = input[key];
    if (raw === null || raw === '') {
      normalized[key] = raw === null ? null : '';
      return;
    }
    const text = String(raw).trim();
    if (CONTROL_CHARS_RE.test(text)) {
      errors[`asset_meta.${key}`] = `${label}不能包含控制字符`;
      return;
    }
    if (text.length > maxLen) {
      errors[`asset_meta.${key}`] = `${label}长度不能超过 ${maxLen} 个字符`;
      return;
    }
    normalized[key] = text;
  };

  checkShortString('provider', 64, '服务商');
  checkShortString('instance_id', 128, '实例 ID');
  checkShortString('purpose', 200, '用途说明');

  if (hasOwn(input, 'ssh_alias') && input.ssh_alias !== undefined) {
    const raw = input.ssh_alias;
    if (raw === null || raw === '') {
      normalized.ssh_alias = raw === null ? null : '';
    } else {
      const text = String(raw).trim();
      if (SHELL_META_RE.test(text) || !SAFE_SSH_IDENTIFIER_RE.test(text)) {
        errors['asset_meta.ssh_alias'] = 'SSH 别名仅支持字母、数字、点、下划线和连字符（且不能以 - 开头，≤64 字符）';
      } else {
        normalized.ssh_alias = text;
      }
    }
  }

  if (hasOwn(input, 'ssh_user') && input.ssh_user !== undefined) {
    const raw = input.ssh_user;
    if (raw === null || raw === '') {
      normalized.ssh_user = raw === null ? null : '';
    } else {
      const text = String(raw).trim();
      if (SHELL_META_RE.test(text) || !SAFE_SSH_IDENTIFIER_RE.test(text)) {
        errors['asset_meta.ssh_user'] = 'SSH 用户名格式无效（≤64 字符，不能包含空白或危险符号）';
      } else {
        normalized.ssh_user = text;
      }
    }
  }

  if (hasOwn(input, 'ssh_host') && input.ssh_host !== undefined) {
    const raw = input.ssh_host;
    if (raw === null || raw === '') {
      normalized.ssh_host = raw === null ? null : '';
    } else {
      const text = String(raw).trim();
      if (text.length > 255 || CONTROL_CHARS_RE.test(text) || SHELL_META_RE.test(text) || text.startsWith('-')) {
        errors['asset_meta.ssh_host'] = 'SSH 主机地址格式无效（≤255 字符，禁止空白与危险符号）';
      } else {
        normalized.ssh_host = text;
      }
    }
  }

  if (hasOwn(input, 'ssh_port') && input.ssh_port !== undefined) {
    const raw = input.ssh_port;
    if (raw === null || raw === '') {
      normalized.ssh_port = null;
    } else {
      const num = Number(raw);
      if (!Number.isInteger(num) || num < 1 || num > 65535) {
        errors['asset_meta.ssh_port'] = 'SSH 端口必须是 1..65535 之间的整数';
      } else {
        normalized.ssh_port = num;
      }
    }
  }

  for (const urlKey of ['panel_url', 'renewal_url'] as const) {
    if (!hasOwn(input, urlKey) || input[urlKey] === undefined) continue;
    const raw = input[urlKey];
    if (raw === null || raw === '') {
      normalized[urlKey] = raw === null ? null : '';
      continue;
    }
    const checked = validateHttpUrl(String(raw), 512);
    if (!checked.ok) {
      errors[`asset_meta.${urlKey}`] = `${urlKey === 'panel_url' ? '控制台链接' : '续费链接'}：${checked.message}`;
    } else {
      normalized[urlKey] = checked.value;
    }
  }

  if (hasOwn(input, 'extra') && input.extra !== undefined) {
    const checkedExtra = parseAssetMetaExtra(input.extra);
    if (!checkedExtra.ok) {
      errors['asset_meta.extra'] = checkedExtra.message;
    } else {
      normalized.extra = checkedExtra.value;
    }
  }

  if (hasOwn(input, 'replace_extra') && input.replace_extra !== undefined) {
    normalized.replace_extra = Boolean(input.replace_extra);
  }

  return finalizeResult(normalized, errors);
}

function validateInstallOptions(
  input: ServerInstallOptions | undefined,
  errors: Record<string, string>,
): ServerInstallOptions | undefined {
  if (input === undefined) return undefined;
  if (!isObjectRecord(input)) {
    errors.install_options = '安装选项必须是对象';
    return undefined;
  }
  const out: ServerInstallOptions = {};
  if (input.target_os !== undefined) {
    if (!ALLOWED_TARGET_OS.has(input.target_os)) {
      errors['install_options.target_os'] = '目标系统仅支持 linux、docker、windows 或 mac';
    } else {
      out.target_os = input.target_os;
    }
  }
  if (input.install_mode !== undefined) {
    if (!ALLOWED_INSTALL_MODES.has(input.install_mode)) {
      errors['install_options.install_mode'] = '安装模式仅支持 current-user 或 cfsm-user';
    } else {
      out.install_mode = input.install_mode;
    }
  }
  if (input.gh_proxy !== undefined && input.gh_proxy !== '') {
    const checked = validateHttpUrl(String(input.gh_proxy), 256);
    if (!checked.ok) {
      errors['install_options.gh_proxy'] = `GitHub 镜像地址无效：${checked.message}`;
    } else {
      out.gh_proxy = checked.value;
    }
  }
  if (input.version !== undefined && input.version !== '') {
    const ver = String(input.version).trim();
    if (ver.length > 64 || CONTROL_CHARS_RE.test(ver) || SHELL_META_RE.test(ver)) {
      errors['install_options.version'] = '探针版本号包含非法字符';
    } else {
      out.version = ver;
    }
  }
  if (input.instance !== undefined && input.instance !== '') {
    const inst = String(input.instance).trim();
    if (inst.length > 64 || CONTROL_CHARS_RE.test(inst) || SHELL_META_RE.test(inst)) {
      errors['install_options.instance'] = '实例标识包含非法字符';
    } else {
      out.instance = inst;
    }
  }
  if (input.host !== undefined && input.host !== '') {
    const checked = validateHttpUrl(String(input.host), 256);
    if (!checked.ok) {
      errors['install_options.host'] = `上报面板地址无效：${checked.message}`;
    } else {
      out.host = checked.value;
    }
  }
  if (input.auto_update !== undefined) {
    out.auto_update = Boolean(input.auto_update);
  }
  return out;
}

export function validateServerPatch(input: ServerPatchPayload): ValidationResult<ServerPatchPayload> {
  const errors: Record<string, string> = {};
  if (!isObjectRecord(input)) {
    return {
      ok: false,
      errors: { payload: '编辑参数必须是对象' },
      firstError: '编辑参数必须是对象',
    };
  }

  const normalized: ServerPatchPayload = {};

  if (hasOwn(input, 'name') && input.name !== undefined) {
    const name = String(input.name).trim();
    if (!name) {
      errors.name = '节点名称不能为空';
    } else if (CONTROL_CHARS_RE.test(name)) {
      errors.name = '节点名称不能包含控制字符';
    } else if (name.length > 100) {
      errors.name = '节点名称不能超过 100 个字符';
    } else {
      normalized.name = name;
    }
  }

  if (hasOwn(input, 'server_group') && input.server_group !== undefined) {
    const group = String(input.server_group ?? '').trim();
    if (CONTROL_CHARS_RE.test(group)) {
      errors.server_group = '分组名称不能包含控制字符';
    } else if (group.length > 64) {
      errors.server_group = '分组名称不能超过 64 个字符';
    } else {
      normalized.server_group = group;
    }
  }

  if (hasOwn(input, 'region') && input.region !== undefined) {
    const region = String(input.region ?? '').trim().toUpperCase();
    if (region && !REGION_RE.test(region)) {
      errors.region = '地区代码仅支持 1..16 位字母、数字、下划线或连字符（如 HK、JP、US）';
    } else {
      normalized.region = region;
    }
  }

  if (hasOwn(input, 'tags') && input.tags !== undefined) {
    const checked = normalizeTagsInput(input.tags, '标签');
    if (!checked.ok) {
      errors.tags = checked.message;
    } else {
      normalized.tags = checked.tags;
    }
  }
  if (hasOwn(input, 'add_tags') && input.add_tags !== undefined) {
    const checked = normalizeTagsInput(input.add_tags, '新增标签');
    if (!checked.ok) {
      errors.add_tags = checked.message;
    } else {
      normalized.add_tags = checked.tags;
    }
  }
  if (hasOwn(input, 'remove_tags') && input.remove_tags !== undefined) {
    const checked = normalizeTagsInput(input.remove_tags, '移除标签');
    if (!checked.ok) {
      errors.remove_tags = checked.message;
    } else {
      normalized.remove_tags = checked.tags;
    }
  }

  if (hasOwn(input, 'note') && input.note !== undefined) {
    const note = String(input.note ?? '').trim();
    if (note.length > 500) {
      errors.note = '备注长度不能超过 500 个字符';
    } else {
      normalized.note = note;
    }
  }

  for (const boolKey of ['is_hidden', 'offline_notify_disabled', 'auto_renewal', 'auto_update'] as const) {
    if (hasOwn(input, boolKey) && input[boolKey] !== undefined) {
      const val = input[boolKey];
      normalized[boolKey] = val === true || val === 1 || val === '1';
    }
  }

  // 财务字段
  if (hasOwn(input, 'price') && input.price !== undefined) {
    const raw = input.price;
    if (raw === null || String(raw).trim() === '') {
      normalized.price = null;
    } else {
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        errors.price = '价格必须为非负数字';
      } else {
        normalized.price = String(raw).trim();
      }
    }
  }

  if (hasOwn(input, 'billing_cycle') && input.billing_cycle !== undefined) {
    const raw = input.billing_cycle;
    if (raw === null || String(raw).trim() === '') {
      normalized.billing_cycle = null;
    } else {
      const cycle = String(raw).trim() as BillingCycle;
      if (!ALLOWED_BILLING_CYCLES.has(cycle)) {
        errors.billing_cycle = '计费周期无效';
      } else {
        normalized.billing_cycle = cycle;
      }
    }
  }

  if (hasOwn(input, 'currency') && input.currency !== undefined) {
    const raw = input.currency;
    if (raw === null || String(raw).trim() === '') {
      normalized.currency = '';
    } else {
      const cur = String(raw).trim();
      if (CONTROL_CHARS_RE.test(cur) || cur.length > 8) {
        errors.currency = '币种符号长度不能超过 8 个字符';
      } else {
        normalized.currency = cur;
      }
    }
  }

  if (hasOwn(input, 'expire_date') && input.expire_date !== undefined) {
    const raw = input.expire_date;
    if (raw === null || String(raw).trim() === '') {
      normalized.expire_date = '';
    } else {
      const dateStr = String(raw).trim();
      if (!isValidCalendarDate(dateStr)) {
        errors.expire_date = '到期日期必须为合法的 YYYY-MM-DD 格式';
      } else {
        normalized.expire_date = dateStr;
      }
    }
  }

  // 流量与超限策略
  let parsedTrafficLimit: number | null | undefined;
  if (hasOwn(input, 'traffic_limit') && input.traffic_limit !== undefined) {
    const raw = input.traffic_limit;
    if (raw === null || String(raw).trim() === '') {
      parsedTrafficLimit = null;
      normalized.traffic_limit = null;
    } else {
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        errors.traffic_limit = '月流量上限（GB）必须为非负数字';
      } else {
        parsedTrafficLimit = num;
        normalized.traffic_limit = num;
      }
    }
  }

  if (hasOwn(input, 'traffic_calc_type') && input.traffic_calc_type !== undefined) {
    if (!ALLOWED_TRAFFIC_CALC_TYPES.has(input.traffic_calc_type)) {
      errors.traffic_calc_type = '流量计费方式仅支持 total、ul、dl 或 max';
    } else {
      normalized.traffic_calc_type = input.traffic_calc_type;
    }
  }

  if (hasOwn(input, 'reset_day') && input.reset_day !== undefined) {
    const num = Number(input.reset_day);
    if (!Number.isInteger(num) || num < 0 || num > 31) {
      errors.reset_day = '流量重置日必须是 0..31 的整数（0 表示不自动重置）';
    } else {
      normalized.reset_day = num;
    }
  }

  if (hasOwn(input, 'traffic_alert_percent') && input.traffic_alert_percent !== undefined) {
    const raw = input.traffic_alert_percent;
    if (raw === null || (raw as unknown) === '') {
      normalized.traffic_alert_percent = null;
    } else {
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0 || num > 100) {
        errors.traffic_alert_percent = '流量告警阈值必须在 0..100 之间';
      } else {
        normalized.traffic_alert_percent = num;
      }
    }
  }

  if (hasOwn(input, 'traffic_overage_action') && input.traffic_overage_action !== undefined) {
    if (!ALLOWED_TRAFFIC_OVERAGE_ACTIONS.has(input.traffic_overage_action)) {
      errors.traffic_overage_action = '超限策略仅支持 none、throttle 或 shutdown';
    } else {
      normalized.traffic_overage_action = input.traffic_overage_action;
    }
  }

  if (hasOwn(input, 'traffic_throttle_kbps') && input.traffic_throttle_kbps !== undefined) {
    const raw = input.traffic_throttle_kbps;
    if (raw === null || (raw as unknown) === '') {
      normalized.traffic_throttle_kbps = null;
    } else {
      const num = Number(raw);
      if (!Number.isInteger(num) || num < 1 || num > 10_000_000) {
        errors.traffic_throttle_kbps = '限速带宽必须是 1..10000000 之间的整数（kb/s）';
      } else {
        normalized.traffic_throttle_kbps = num;
      }
    }
  }

  // 联动校验：选择 throttle 必须有有效限速值；若同次传入 traffic_limit=0/null 且设置超限动作需提示
  if (normalized.traffic_overage_action === 'throttle') {
    const kbps = normalized.traffic_throttle_kbps;
    if (kbps === null || kbps === undefined || kbps < 1) {
      errors.traffic_throttle_kbps = '启用超限限速时，必须填写大于 0 的限速带宽（kb/s）';
    }
  }
  if (
    parsedTrafficLimit !== undefined &&
    (parsedTrafficLimit === null || parsedTrafficLimit <= 0) &&
    normalized.traffic_overage_action &&
    normalized.traffic_overage_action !== 'none'
  ) {
    errors.traffic_overage_action = '未设置大于 0 的月流量上限时，不能启用限速或关机超限策略';
  }

  for (const corrKey of ['rx_correction', 'tx_correction'] as const) {
    if (!hasOwn(input, corrKey) || input[corrKey] === undefined) continue;
    const raw = input[corrKey];
    if (raw === null || (raw as unknown) === '') {
      normalized[corrKey] = null;
    } else {
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        errors[corrKey] = `${corrKey === 'rx_correction' ? '入站' : '出站'}流量修正值必须为有效数字`;
      } else {
        normalized[corrKey] = num;
      }
    }
  }

  // 探针与自定义测速
  if (hasOwn(input, 'interface') && input.interface !== undefined) {
    const raw = input.interface;
    if (raw === null || String(raw).trim() === '') {
      normalized.interface = '';
    } else {
      const iface = String(raw).trim();
      if (CONTROL_CHARS_RE.test(iface) || iface.length > 64) {
        errors.interface = '网卡名称长度不能超过 64 个字符';
      } else {
        normalized.interface = iface;
      }
    }
  }

  if (hasOwn(input, 'collect_interval') && input.collect_interval !== undefined) {
    const num = Number(input.collect_interval);
    if (!ALLOWED_COLLECT_INTERVALS.has(num)) {
      errors.collect_interval = '采集间隔仅支持 0（自动）、1、2、5 或 10 秒';
    } else {
      normalized.collect_interval = num;
    }
  }

  if (hasOwn(input, 'report_interval') && input.report_interval !== undefined) {
    const num = Number(input.report_interval);
    if (!ALLOWED_REPORT_INTERVALS.has(num)) {
      errors.report_interval = '上报间隔仅支持 30、60、120 或 180 秒';
    } else {
      normalized.report_interval = num;
    }
  }

  if (hasOwn(input, 'wss_report_interval') && input.wss_report_interval !== undefined) {
    const num = Number(input.wss_report_interval);
    if (!ALLOWED_WSS_REPORT_INTERVALS.has(num)) {
      errors.wss_report_interval = 'WSS 实时上报间隔仅支持 1..5 秒';
    } else {
      normalized.wss_report_interval = num;
    }
  }

  if (hasOwn(input, 'connection_mode') && input.connection_mode !== undefined) {
    if (!ALLOWED_CONNECTION_MODES.has(input.connection_mode)) {
      errors.connection_mode = '连接模式仅支持 auto 或 http';
    } else {
      normalized.connection_mode = input.connection_mode;
    }
  }

  if (hasOwn(input, 'ping_mode') && input.ping_mode !== undefined) {
    if (!ALLOWED_PING_MODES.has(input.ping_mode)) {
      errors.ping_mode = 'Ping 模式仅支持 tcp 或 icmp';
    } else {
      normalized.ping_mode = input.ping_mode;
    }
  }

  const probeTargets = [
    'custom_ct',
    'custom_cu',
    'custom_cm',
    'custom_bd',
    'node_1',
    'node_2',
    'node_3',
    'node_4',
  ] as const;
  for (const key of probeTargets) {
    if (!hasOwn(input, key) || input[key] === undefined) continue;
    const raw = input[key];
    if (raw === null || String(raw).trim() === '') {
      normalized[key] = '';
    } else {
      const val = String(raw).trim();
      if (CONTROL_CHARS_RE.test(val) || val.length > 255) {
        errors[key] = '测速目标格式无效（不能超过 255 字符或包含控制字符）';
      } else {
        normalized[key] = val;
      }
    }
  }

  if (hasOwn(input, 'asset_meta') && input.asset_meta !== undefined) {
    const metaCheck = validateAssetMetaPatch(input.asset_meta);
    if (!metaCheck.ok) {
      Object.assign(errors, metaCheck.errors);
    } else if (metaCheck.value) {
      normalized.asset_meta = metaCheck.value;
    }
  }

  return finalizeResult(normalized, errors);
}

export function validateServerCreate(
  input: Partial<ServerCreatePayload>,
): ValidationResult<ServerCreatePayload> {
  const errors: Record<string, string> = {};
  if (!isObjectRecord(input)) {
    return {
      ok: false,
      errors: { payload: '新增节点参数必须是对象' },
      firstError: '新增节点参数必须是对象',
    };
  }

  const rawName = String(input.name ?? '').trim();
  if (!rawName) {
    errors.name = '节点名称不能为空';
  }

  const patchCheck = validateServerPatch(input);
  Object.assign(errors, patchCheck.errors);

  const installOptions = validateInstallOptions(input.install_options, errors);

  const normalized: ServerCreatePayload = {
    ...(patchCheck.value || {}),
    name: rawName,
    include_install_command: input.include_install_command !== false,
    ...(installOptions ? { install_options: installOptions } : {}),
  };

  return finalizeResult(normalized, errors);
}

export function isValidFqdn(rawDomain: string): boolean {
  const domain = String(rawDomain ?? '').trim().toLowerCase();
  if (!domain || domain.length > 253) return false;
  if (CONTROL_CHARS_RE.test(domain) || /\s/.test(domain)) return false;
  if (domain.includes('://') || domain.includes('/') || domain.includes('*') || domain.includes(':')) {
    return false;
  }
  if (domain.startsWith('.') || domain.endsWith('.')) return false;
  if (IPV4_LITERAL_RE.test(domain)) return false;

  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!FQDN_LABEL_RE.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  return FQDN_TLD_RE.test(tld);
}

export function parseDdnsDomains(raw: string | string[]): string[] {
  const tokens = Array.isArray(raw)
    ? raw.flatMap((entry) => String(entry ?? '').split(/[\s,;，；\r\n]+/))
    : String(raw ?? '').split(/[\s,;，；\r\n]+/);

  const seen = new Set<string>();
  const domains: string[] = [];
  for (const item of tokens) {
    const clean = item.trim().toLowerCase().replace(/\.$/, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    domains.push(clean);
  }
  return domains;
}

export function validateDdnsConfig(
  input: Partial<DdnsUpdatePayload> & { rawDomains?: string },
): ValidationResult<DdnsUpdatePayload> {
  const errors: Record<string, string> = {};
  if (!isObjectRecord(input)) {
    return {
      ok: false,
      errors: { payload: 'DDNS 配置必须是对象' },
      firstError: 'DDNS 配置必须是对象',
    };
  }

  const enabled = Boolean(input.enabled);
  const domains = parseDdnsDomains(
    input.domains !== undefined ? input.domains : (input.rawDomains ?? ''),
  );

  if (domains.length > MAX_DDNS_DOMAINS) {
    errors.domains = `单机最多支持绑定 ${MAX_DDNS_DOMAINS} 个 DDNS 域名`;
  } else if (enabled && domains.length === 0) {
    errors.domains = '启用 DDNS 时请至少填写 1 个有效域名（FQDN）';
  } else {
    const invalidDomains = domains.filter((d) => !isValidFqdn(d));
    if (invalidDomains.length > 0) {
      errors.domains = `域名格式无效：${invalidDomains.slice(0, 3).join(', ')}`;
    }
  }

  const recordTypes = (input.record_types ?? 'both') as DdnsRecordTypes;
  if (!ALLOWED_DDNS_RECORD_TYPES.has(recordTypes)) {
    errors.record_types = '记录类型仅支持 A、AAAA 或 both';
  }

  const proxied = Boolean(input.proxied);
  let ttl = 1;
  if (proxied) {
    // 开启 Cloudflare 小黄云代理时，TTL 强制自动归一为 1 (Auto)
    ttl = 1;
  } else if (input.ttl === undefined || input.ttl === null || (input.ttl as unknown) === '') {
    ttl = 1;
  } else {
    const parsedTtl = Number(input.ttl);
    if (!Number.isInteger(parsedTtl) || (parsedTtl !== 1 && (parsedTtl < 60 || parsedTtl > 86400))) {
      errors.ttl = 'TTL 必须为 1（自动）或 60..86400 之间的整数';
    } else {
      ttl = parsedTtl;
    }
  }

  let zoneId: string | undefined;
  if (input.zone_id !== undefined && input.zone_id !== null && String(input.zone_id).trim() !== '') {
    const trimmedZone = String(input.zone_id).trim();
    if (!ZONE_ID_RE.test(trimmedZone)) {
      errors.zone_id = 'Zone ID 仅允许字母、数字、下划线和连字符（≤64 字符）';
    } else {
      zoneId = trimmedZone;
    }
  }

  const normalized: DdnsUpdatePayload = {
    enabled,
    domains,
    record_types: ALLOWED_DDNS_RECORD_TYPES.has(recordTypes) ? recordTypes : 'both',
    proxied,
    ttl,
    ...(zoneId !== undefined ? { zone_id: zoneId } : {}),
  };

  return finalizeResult(normalized, errors);
}

/**
 * 纯本地正则检测文本是否为可切换的新 CFSM API Token 候选（绝不发起网络请求）。
 */
export function parseClipboardTokenCandidate(
  text: string,
  currentToken = '',
): ClipboardTokenCandidateResult {
  if (typeof text !== 'string' || !text) {
    return { valid: false, token: '', reason: '剪贴板为空' };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(text)) {
    return { valid: false, token: '', reason: '包含空白、换行或控制字符' };
  }
  if (text.length < 20 || text.length > 512) {
    return { valid: false, token: '', reason: '长度不符合 CFSM Token 规范' };
  }
  if (!CFSM_TOKEN_RE.test(text)) {
    return { valid: false, token: '', reason: '不符合 cfsm_ 令牌格式' };
  }
  const saved = String(currentToken ?? '').trim();
  if (saved && text === saved) {
    return { valid: false, token: text, reason: '与当前已保存令牌相同' };
  }
  return { valid: true, token: text };
}

/**
 * 读取剪贴板并纯本地检测是否存在新的 CFSM Token 候选（零网络请求）。
 */
export function detectClipboardTokenCandidate(
  source: (() => string) | { readClipboardText: () => string },
  currentToken = '',
): ClipboardTokenCandidateResult {
  let raw = '';
  try {
    raw = typeof source === 'function' ? source() : source.readClipboardText();
  } catch {
    return { valid: false, token: '', reason: '无法读取剪贴板' };
  }
  return parseClipboardTokenCandidate(raw, currentToken);
}
