import { pinyin } from 'pinyin-pro';
import type {
  CfsmMainPushItem,
  QuickFilterKey,
  ServerCardItem,
  SortKey,
} from '../types/cfsm';
import {
  formatBytes,
  formatExpiryText,
  formatPercent,
  formatPingMs,
  resolvePrimaryIp,
} from './format';
import {
  isDriftedServer,
  isExpiringServer,
  isHighTrafficServer,
} from './normalizer';

export const REGION_ALIASES: Record<string, string> = {
  HK: '香港 hongkong',
  JP: '日本 东京 大阪 tokyo osaka japan',
  SG: '新加坡 狮城 singapore',
  US: '美国 洛杉矶 圣何塞 纽约 美西 美东 usa',
  DE: '德国 法兰克福 欧洲 germany frankfurt',
  GB: '英国 伦敦 欧洲 uk london',
  UK: '英国 伦敦 欧洲 gb london',
  KR: '韩国 首尔 korea seoul',
  TW: '台湾 台北 taiwan taipei',
  NL: '荷兰 阿姆斯特丹 欧洲 netherlands',
  FR: '法国 巴黎 欧洲 france paris',
  CA: '加拿大 canada',
  AU: '澳大利亚 悉尼 australia',
  CN: '中国 大陆 china',
  RU: '俄罗斯 russia',
  IN: '印度 india',
};

const BARE_TRIGGER_KEYWORDS = new Set([
  'vps',
  'sm',
  'cfsm',
  '服务器监控',
  'vps设置',
  'sm设置',
  'cfsm设置',
]);

const PREFIX_TRIGGER_RE = /^(?:vps|sm|cfsm|服务器监控)\s+/i;
const CJK_RE = /[\u4e00-\u9fff]/;

interface PinyinForms {
  rawLower: string;
  full: string;
  fullZhOnly: string;
  initials: string;
}

export interface ServerSearchEntry {
  server: ServerCardItem;
  name: PinyinForms;
  group: PinyinForms;
  region: PinyinForms;
  tags: PinyinForms;
  provider: PinyinForms;
  purpose: PinyinForms;
  note: PinyinForms;
  network: string;
  system: string;
  combined: string;
}

export interface SearchServersOptions {
  query?: string;
  filter?: QuickFilterKey;
  group?: string;
  includeHidden?: boolean;
  sort?: SortKey;
  expiringWithinDays?: number;
  highTrafficThreshold?: number;
}

export interface SearchMatchResult {
  server: ServerCardItem;
  score: number;
}

interface ParsedSearchQuery {
  terms: string[];
  inlineFilter: QuickFilterKey | null;
  groupFilter: string;
  regionFilter: string;
  tagFilter: string;
  providerFilter: string;
}

function buildPinyinForms(text: string): PinyinForms {
  const clean = text.trim();
  const rawLower = clean.toLowerCase();
  if (!clean || !CJK_RE.test(clean)) {
    return { rawLower, full: rawLower.replace(/\s+/g, ''), fullZhOnly: '', initials: '' };
  }

  const syllables = pinyin(clean, {
    toneType: 'none',
    type: 'array',
    nonZh: 'consecutive',
  });
  const zhOnlySyllables = pinyin(clean, {
    toneType: 'none',
    type: 'array',
    nonZh: 'removed',
  });

  const full = syllables.map((part) => part.replace(/\s+/g, '')).join('').toLowerCase();
  const fullZhOnly = zhOnlySyllables.join('').toLowerCase();
  const initials = zhOnlySyllables
    .map((part) => (part ? part[0] : ''))
    .join('')
    .toLowerCase();

  return { rawLower, full, fullZhOnly, initials };
}

export function buildSearchIndex(servers: ServerCardItem[]): ServerSearchEntry[] {
  return servers.map((server) => {
    const regionAlias = REGION_ALIASES[server.region.toUpperCase()] || '';
    const regionSource = [server.region, regionAlias].filter(Boolean).join(' ');

    const name = buildPinyinForms(server.name);
    const group = buildPinyinForms(server.group);
    const region = buildPinyinForms(regionSource);
    const tags = buildPinyinForms(server.tags.join(' '));
    const provider = buildPinyinForms(server.assetMeta.provider);
    const purpose = buildPinyinForms(server.assetMeta.purpose);
    const note = buildPinyinForms(server.note);

    const network = [
      server.ipv4,
      server.ipv6,
      server.ddns?.domain || '',
      ...(server.ddns?.domains || []),
      server.assetMeta.sshAlias,
      server.assetMeta.sshHost,
      server.assetMeta.instanceId,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    const system = [server.id, server.os, server.arch, server.cpuInfo]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    const combined = [
      name.rawLower,
      name.full,
      name.initials,
      group.rawLower,
      group.full,
      group.initials,
      region.rawLower,
      region.full,
      region.initials,
      tags.rawLower,
      tags.full,
      tags.initials,
      provider.rawLower,
      provider.full,
      provider.initials,
      purpose.rawLower,
      purpose.full,
      purpose.initials,
      note.rawLower,
      note.full,
      note.initials,
      network,
      system,
    ]
      .filter(Boolean)
      .join(' ');

    return {
      server,
      name,
      group,
      region,
      tags,
      provider,
      purpose,
      note,
      network,
      system,
      combined,
    };
  });
}

export function extractQueryFromEnterPayload(type: string, payload: unknown): string {
  if (typeof payload !== 'string') return '';
  const trimmed = payload.trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();
  if (type === 'text' && BARE_TRIGGER_KEYWORDS.has(lower)) {
    return '';
  }

  if (BARE_TRIGGER_KEYWORDS.has(lower)) {
    return '';
  }

  return trimmed.replace(PREFIX_TRIGGER_RE, '').trim();
}

function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const terms: string[] = [];
  let inlineFilter: QuickFilterKey | null = null;
  let groupFilter = '';
  let regionFilter = '';
  let tagFilter = '';
  let providerFilter = '';

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === '@online' || lower === '@on' || lower === 'status:online') {
      inlineFilter = 'online';
      continue;
    }
    if (lower === '@offline' || lower === '@off' || lower === 'status:offline') {
      inlineFilter = 'offline';
      continue;
    }
    if (lower === '@expiring' || lower === '@exp' || lower === 'status:expiring') {
      inlineFilter = 'expiring';
      continue;
    }
    if (lower === '@high' || lower === '@traffic' || lower === 'status:high-traffic') {
      inlineFilter = 'high-traffic';
      continue;
    }
    if (lower === '@drifted' || lower === '@ddns' || lower === 'status:drifted') {
      inlineFilter = 'drifted';
      continue;
    }
    if (lower.startsWith('g:') || lower.startsWith('group:')) {
      groupFilter = lower.slice(lower.indexOf(':') + 1).trim();
      continue;
    }
    if (lower.startsWith('r:') || lower.startsWith('region:')) {
      regionFilter = lower.slice(lower.indexOf(':') + 1).trim();
      continue;
    }
    if (lower.startsWith('t:') || lower.startsWith('tag:')) {
      tagFilter = lower.slice(lower.indexOf(':') + 1).trim();
      continue;
    }
    if (lower.startsWith('p:') || lower.startsWith('provider:')) {
      providerFilter = lower.slice(lower.indexOf(':') + 1).trim();
      continue;
    }
    terms.push(lower);
  }

  return {
    terms,
    inlineFilter,
    groupFilter,
    regionFilter,
    tagFilter,
    providerFilter,
  };
}

export function matchesQuickFilter(
  server: ServerCardItem,
  filter: QuickFilterKey = 'all',
  expiringWithinDays = 30,
  highTrafficThreshold = 85,
): boolean {
  switch (filter) {
    case 'online':
      return server.isOnline;
    case 'offline':
      return !server.isOnline;
    case 'expiring':
      return isExpiringServer(server, expiringWithinDays);
    case 'high-traffic':
      return isHighTrafficServer(server, highTrafficThreshold);
    case 'drifted':
      return isDriftedServer(server);
    case 'all':
    default:
      return true;
  }
}

function matchPinyinField(field: PinyinForms, term: string, weights: { exact: number; prefix: number; sub: number; pinyin: number }): number {
  if (!term) return 0;
  if (field.rawLower === term) return weights.exact;
  if (field.rawLower.startsWith(term)) return weights.prefix;
  if (field.rawLower.includes(term)) return weights.sub;
  if (field.initials && field.initials.startsWith(term)) return weights.pinyin + 8;
  if (field.initials && field.initials.includes(term)) return weights.pinyin + 4;
  if (field.fullZhOnly && field.fullZhOnly.startsWith(term)) return weights.pinyin + 6;
  if (field.fullZhOnly && field.fullZhOnly.includes(term)) return weights.pinyin + 2;
  if (field.full && field.full.startsWith(term)) return weights.pinyin + 6;
  if (field.full && field.full.includes(term)) return weights.pinyin;
  return 0;
}

function scoreEntryForTerm(entry: ServerSearchEntry, term: string): number {
  const { server } = entry;

  if (
    entry.name.rawLower === term ||
    server.ipv4.toLowerCase() === term ||
    server.ipv6.toLowerCase() === term ||
    server.assetMeta.sshAlias.toLowerCase() === term ||
    (server.ddns?.domains.some((d) => d === term) ?? false)
  ) {
    return 120;
  }

  const nameScore = matchPinyinField(entry.name, term, {
    exact: 120,
    prefix: 95,
    sub: 80,
    pinyin: 68,
  });
  if (nameScore > 0) return nameScore;

  if (entry.network.includes(term)) return 76;

  const regionScore = matchPinyinField(entry.region, term, {
    exact: 70,
    prefix: 64,
    sub: 58,
    pinyin: 52,
  });
  if (regionScore > 0) return regionScore;

  const tagScore = matchPinyinField(entry.tags, term, {
    exact: 65,
    prefix: 58,
    sub: 52,
    pinyin: 46,
  });
  if (tagScore > 0) return tagScore;

  const groupScore = matchPinyinField(entry.group, term, {
    exact: 60,
    prefix: 54,
    sub: 48,
    pinyin: 42,
  });
  if (groupScore > 0) return groupScore;

  const providerScore = matchPinyinField(entry.provider, term, {
    exact: 56,
    prefix: 50,
    sub: 44,
    pinyin: 38,
  });
  if (providerScore > 0) return providerScore;

  const purposeScore = matchPinyinField(entry.purpose, term, {
    exact: 42,
    prefix: 38,
    sub: 32,
    pinyin: 28,
  });
  if (purposeScore > 0) return purposeScore;

  const noteScore = matchPinyinField(entry.note, term, {
    exact: 36,
    prefix: 32,
    sub: 26,
    pinyin: 22,
  });
  if (noteScore > 0) return noteScore;

  if (entry.system.includes(term)) return 18;
  return 0;
}

function getAttentionPriority(server: ServerCardItem): number {
  let score = 0;
  if (server.degraded) score += 4;
  if (isDriftedServer(server)) score += 3;
  if (server.trafficExhausted) score += 3;
  else if (isHighTrafficServer(server)) score += 2;
  if (isExpiringServer(server, 7)) score += 2;
  return score;
}

function compareMatches(a: SearchMatchResult, b: SearchMatchResult, sort: SortKey, filter: QuickFilterKey): number {
  if (sort === 'smart') {
    if (b.score !== a.score) return b.score - a.score;
    if (filter !== 'offline' && a.server.isOnline !== b.server.isOnline) {
      return a.server.isOnline ? -1 : 1;
    }
    const attnDiff = getAttentionPriority(b.server) - getAttentionPriority(a.server);
    if (attnDiff !== 0) return attnDiff;
    if (a.server.sortOrder !== b.server.sortOrder) {
      return a.server.sortOrder - b.server.sortOrder;
    }
    return a.server.name.localeCompare(b.server.name, 'zh-Hans-CN');
  }

  switch (sort) {
    case 'name':
      return a.server.name.localeCompare(b.server.name, 'zh-Hans-CN');
    case 'cpu':
      return b.server.cpuPercent - a.server.cpuPercent;
    case 'ram':
      return b.server.ramPercent - a.server.ramPercent;
    case 'traffic':
      return (b.server.trafficUsedPercent ?? -1) - (a.server.trafficUsedPercent ?? -1);
    case 'expire': {
      const aDays = a.server.daysUntilExpire ?? Number.MAX_SAFE_INTEGER;
      const bDays = b.server.daysUntilExpire ?? Number.MAX_SAFE_INTEGER;
      return aDays - bDays;
    }
    case 'latency': {
      const aPing = a.server.threeNet.minPingMs ?? Number.MAX_SAFE_INTEGER;
      const bPing = b.server.threeNet.minPingMs ?? Number.MAX_SAFE_INTEGER;
      return aPing - bPing;
    }
    default:
      return 0;
  }
}

function isSearchEntryList(input: ServerSearchEntry[] | ServerCardItem[]): input is ServerSearchEntry[] {
  return input.length > 0 && 'combined' in input[0] && 'server' in input[0];
}

export function searchServers(
  indexOrServers: ServerSearchEntry[] | ServerCardItem[],
  options: SearchServersOptions = {},
): SearchMatchResult[] {
  // 首屏无关键词时直接筛选和排序，避免为每个节点计算拼音。
  if (!options.query?.trim() && !options.group && !isSearchEntryList(indexOrServers)) {
    const filter = options.filter || 'all';
    return indexOrServers
      .filter((server) => (options.includeHidden || !server.isHidden) &&
        matchesQuickFilter(server, filter, options.expiringWithinDays, options.highTrafficThreshold))
      .map((server) => ({ server, score: 0 }))
      .sort((a, b) => compareMatches(a, b, options.sort || 'smart', filter));
  }
  const entries = indexOrServers.length === 0
    ? []
    : (isSearchEntryList(indexOrServers) ? indexOrServers : buildSearchIndex(indexOrServers));

  const parsed = parseSearchQuery(options.query || '');
  const effectiveFilter: QuickFilterKey = parsed.inlineFilter || options.filter || 'all';
  const effectiveGroup = (parsed.groupFilter || options.group || '').trim().toLowerCase();
  const includeHidden = Boolean(options.includeHidden);
  const sort: SortKey = options.sort || 'smart';
  const expiringWithinDays = options.expiringWithinDays ?? 30;
  const highTrafficThreshold = options.highTrafficThreshold ?? 85;

  const matches: SearchMatchResult[] = [];

  for (const entry of entries) {
    const { server } = entry;
    if (!includeHidden && server.isHidden) continue;
    if (!matchesQuickFilter(server, effectiveFilter, expiringWithinDays, highTrafficThreshold)) {
      continue;
    }

    if (effectiveGroup && !entry.group.rawLower.includes(effectiveGroup) && !entry.group.full.includes(effectiveGroup)) {
      continue;
    }
    if (parsed.regionFilter && !entry.region.rawLower.includes(parsed.regionFilter) && !entry.region.full.includes(parsed.regionFilter) && !entry.region.initials.includes(parsed.regionFilter)) {
      continue;
    }
    if (parsed.tagFilter && !entry.tags.rawLower.includes(parsed.tagFilter) && !entry.tags.full.includes(parsed.tagFilter)) {
      continue;
    }
    if (parsed.providerFilter && !entry.provider.rawLower.includes(parsed.providerFilter) && !entry.provider.full.includes(parsed.providerFilter)) {
      continue;
    }

    let totalScore = 0;
    let allMatched = true;
    for (const term of parsed.terms) {
      const termScore = scoreEntryForTerm(entry, term);
      if (termScore <= 0) {
        allMatched = false;
        break;
      }
      totalScore += termScore;
    }

    if (!allMatched) continue;
    matches.push({ server, score: totalScore });
  }

  matches.sort((a, b) => compareMatches(a, b, sort, effectiveFilter));
  return matches;
}

export function buildMainPushResults(
  serversOrIndex: ServerSearchEntry[] | ServerCardItem[],
  rawPayload: unknown,
  maxItems = 6,
  includeHidden = false,
  configured = true,
): CfsmMainPushItem[] {
  const limit = Math.max(1, Math.min(20, Math.trunc(maxItems) || 6));
  const payloadStr = typeof rawPayload === 'string' ? rawPayload : '';
  const query = extractQueryFromEnterPayload('regex', payloadStr);

  if (!configured || serversOrIndex.length === 0) {
    return [
      {
        icon: 'logo.png',
        text: configured ? '暂无节点缓存 · 回车检查设置' : '未配置 CFSM · 回车进入首次设置',
        title: configured ? '确认连接后保存设置，同步节点快照' : '配置面板地址与只读 API Token 后即可搜索 VPS',
        action: 'open-settings',
      },
    ];
  }

  const results = searchServers(serversOrIndex, {
    query,
    includeHidden,
    sort: 'smart',
  }).slice(0, limit);

  return results.map(({ server }) => {
    const statusDot = !server.isOnline ? '🔴' : (server.degraded || isDriftedServer(server) ? '🟡' : '🟢');
    const cpuPart = `CPU ${formatPercent(server.cpuPercent, 0)}`;
    const ramPart = `RAM ${formatPercent(server.ramPercent, 0)}`;

    const trafficPart = server.trafficUsedPercent !== null
      ? `流量 ${formatPercent(server.trafficUsedPercent, 0)}`
      : `流量 ${formatBytes(server.trafficUsedBytes, 1)}`;

    const primaryIp = resolvePrimaryIp(server, 'v4');
    const addrPart = primaryIp || server.ddns?.domains[0] || server.assetMeta.sshAlias || '--';

    const textParts = [
      `${statusDot} ${server.name}`,
      server.isOnline ? `${cpuPart} · ${ramPart}` : '离线',
      trafficPart,
      addrPart,
    ];

    const pingSummary = server.isOnline
      ? `电信 ${formatPingMs(server.threeNet.ct)} / 联通 ${formatPingMs(server.threeNet.cu)} / 移动 ${formatPingMs(server.threeNet.cm)}`
      : '节点当前离线';

    const expiry = formatExpiryText(server.daysUntilExpire, server.expireDate, server.autoRenewal);
    const titleParts = [
      `${server.group}${server.region ? ` · ${server.region}` : ''}`,
      pingSummary,
      server.ddns?.domains[0] ? `DDNS: ${server.ddns.domains[0]}${server.ddns.ipDrifted ? '(IP漂移)' : ''}` : '',
      expiry.level !== 'none' ? `到期: ${expiry.text}` : '',
      server.assetMeta.sshAlias ? `SSH: ${server.assetMeta.sshAlias}` : '',
      server.note ? `备注: ${server.note}` : '',
    ].filter(Boolean);

    return {
      icon: 'logo.png',
      text: textParts.join(' · '),
      title: titleParts.join(' | '),
      serverId: server.id,
      serverName: server.name,
      ip: primaryIp,
      action: 'select-server',
    };
  });
}
