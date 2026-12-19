import { match } from 'pinyin-pro';
import { REGION_ALIASES } from './lib/search';
import { Copy, SquareTerminal, ExternalLink, FileCode2, ChevronRight } from 'lucide-react';
import type { ServerCardItem as Node, DefaultActionKey, PluginConfig } from './types/cfsm';
import { isHighTrafficServer, isExpiringServer } from './lib/normalizer';
import {
  formatBytes as bytes,
  formatMb,
  formatSpeed,
  formatPingMs,
  formatPercent as pct,
  formatPrice,
  formatExpiryText,
  formatUptime,
  getPingLevel,
  resolvePrimaryIp,
} from './lib/format';
import { actions, Modal } from './Settings';
export type Run = (node: Node, key: DefaultActionKey | 'copy' | 'link', value?: string) => void;
interface Props {
  node: Node;
  run: Run;
}
const buttons = [
  ['copy-ip', Copy, 'C'],
  ['copy-ssh', FileCode2, 'S'],
  ['open-ssh', SquareTerminal, 'T'],
  ['open-panel', ExternalLink, 'O'],
  ['details', ChevronRight, 'I'],
] as const;
function Buttons({ node, run, wide = false }: Props & { wide?: boolean }) {
  return (
    <div className="buttons">
      {buttons.map(([key, Icon, k]) =>
        wide && key === 'details' ? null : (
          <button
            key={key}
            title={actions[key] + ' · ⌘' + k}
            aria-label={actions[key]}
            onClick={() => run(node, key)}
          >
            <Icon />
            {wide && actions[key]}
          </button>
        ),
      )}
    </div>
  );
}
const size = (used: number, total: number) => (total ? formatMb(used) + ' / ' + formatMb(total) : '—');
const cost = (n: Node) => formatPrice(n.price, n.currency, n.billingCycle);
const traffic = (n: Node) =>
  bytes(n.trafficUsedBytes) + ' / ' + (n.trafficLimitBytes ? bytes(n.trafficLimitBytes) : '不限');
const speed = (n: Node) => '↑ ' + formatSpeed(n.netOutSpeedBps) + '   ↓ ' + formatSpeed(n.netInSpeedBps);
function Bar({ value }: { value: number | null }) {
  return (
    <div className="track">
      <div
        className={value !== null && value >= 85 ? 'bad' : value !== null && value >= 60 ? 'warn' : 'good'}
        style={{ width: Math.min(value ?? 0, 100) + '%' }}
      />
    </div>
  );
}
function range(text: string, term: string) {
  const start = text.toLowerCase().indexOf(term);
  if (start >= 0) return [start, start + term.length] as const;
  if (!/[一-龥]/.test(text) || !/[a-z]/.test(term)) return;
  const positions = match(text, term, { continuous: true });
  if (positions?.length) return [positions[0], positions[positions.length - 1] + 1] as const;
}

function highlights(n: Node, query: string) {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t && !t.startsWith('@') && !t.startsWith('status:'));
  if (!terms.length) return { title: n.name };
  const marked = new Set<number>();
  let source;
  for (const token of terms) {
    const term = token.replace(/^(?:group|g|region|r|tag|t|provider|p):/, '');
    if (!term) continue;
    const hit = range(n.name, term);
    if (hit) {
      for (let i = hit[0]; i < hit[1]; i++) marked.add(i);
      continue;
    }
    if (source) continue;
    const a = n.assetMeta;
    const fields = [
      ['地区', n.region],
      ['IP', n.ipv4],
      ['IP', n.ipv6],
      ['DDNS', n.ddns?.domains.join(' ') || ''],
      ['SSH', a.sshAlias + ' ' + a.sshHost],
      ['实例', a.instanceId],
      ['地区', REGION_ALIASES[n.region] || ''],
      ['标签', n.tags.join(' ')],
      ['分组', n.group],
      ['厂商', a.provider],
      ['用途', a.purpose],
      ['备注', n.note],
      ['系统', [n.id, n.os, n.arch, n.cpuInfo].join(' ')],
    ];
    for (const [label, text] of fields) {
      const found = range(text, term);
      if (!found) continue;
      const [start, end] = found;
      source = (
        <div className="source" title={text}>
          命中{label}：{start > 6 ? '…' : ''}
          {text.slice(Math.max(0, start - 6), start)}
          <mark>{text.slice(start, end)}</mark>
          {text.slice(end, end + 10)}
          {text.length > end + 10 ? '…' : ''}
        </div>
      );
      break;
    }
  }
  const title = [];
  for (let i = 0; i < n.name.length;) {
    const start = i++;
    while (i < n.name.length && marked.has(i) === marked.has(start)) i++;
    const chunk = n.name.slice(start, i);
    title.push(marked.has(start) ? <mark key={start}>{chunk}</mark> : chunk);
  }
  return { title, source };
}
export function Card({
  node: n,
  run,
  query,
  active,
  select,
  extra,
  preferred,
}: Props & {
  extra: React.ReactNode;
  query: string;
  active: boolean;
  select: () => void;
  preferred: PluginConfig['preferredIpVersion'];
}) {
  const { title, source } = highlights(n, query);
  const expiry = formatExpiryText(n.daysUntilExpire, n.expireDate);
  const ip = resolvePrimaryIp(n, preferred) || n.ddns?.domains[0];
  const metrics = [
    ['CPU', n.cpuPercent, 'Load ' + n.loadAvg[0].toFixed(2)],
    ['内存', n.ramPercent, size(n.ramUsedMb, n.ramTotalMb)],
    ['磁盘', n.diskPercent, size(n.diskUsedMb, n.diskTotalMb)],
  ] as const;
  return (
    <article
      aria-label={n.name}
      aria-current={active}
      onFocus={select}
      onClick={(e) => {
        select();
        if (!(e.target as Element).closest('button')) run(n, 'details');
      }}
    >
      <header>
        <i title={n.isOnline ? '在线' : '离线'} className={n.isOnline ? 'good' : 'bad'} />
        <strong title={n.name}>{title}</strong>
        <small>{[n.region, n.group].filter(Boolean).join(' · ')}</small>
        {!n.isOnline && <small className="bad">离线</small>}
        {isExpiringServer(n) && (
          <small className={expiry.level === 'warning' ? 'warn' : 'bad'}>
            {(n.daysUntilExpire ?? 0) > 0 ? n.daysUntilExpire + '天到期' : expiry.text}
          </small>
        )}
        {isHighTrafficServer(n) && <small className="bad">流量{pct(n.trafficUsedPercent, 0)}</small>}
        {n.ddns?.ipDrifted && <small className="warn">DDNS漂移</small>}
        {extra}
      </header>
      {source}
      <div className="metrics">
        {metrics.map(([label, v, sub]) => (
          <div key={label}>
            <div className="line">
              {label}
              <b>{pct(v)}</b>
            </div>
            <Bar value={v} />
            <div className="sub">{sub}</div>
          </div>
        ))}
      </div>
      <div className="line net">
        <span>{speed(n)}</span>
        <div>
          {[n.threeNet.ct, n.threeNet.cu, n.threeNet.cm].map((s) => (
            <span key={s.key} title={s.label + ' ' + formatPingMs(s)}>
              {s.label[0]}{' '}
              <b className={getPingLevel(s.pingMs, s.lossPercent, s.timeout, s.disabled)}>
                {formatPingMs(s)}
              </b>
            </span>
          ))}
        </div>
      </div>
      <div className="line quota">
        月流量 <Bar value={n.trafficUsedPercent} />
        {traffic(n)} <b>{pct(n.trafficUsedPercent)}</b>
      </div>
      <footer>
        <button className="address" title={ip} onClick={() => run(n, 'copy-ip')}>
          {ip || '无地址'}
        </button>
        <span title={expiry.text}>
          {cost(n)}
          {!isExpiringServer(n) && n.daysUntilExpire !== null && (
            <span className="expiry"> · {n.daysUntilExpire}天</span>
          )}
        </span>
        <Buttons node={n} run={run} />
      </footer>
    </article>
  );
}

export function Detail({
  node: n,
  run,
  close,
  extra,
}: Props & { extra: React.ReactNode; close: () => void }) {
  const a = n.assetMeta,
    d = n.ddns;
  const date = (t: number) =>
    t
      ? new Date(t).toLocaleString('zh-CN', {
          hour12: false,
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : '—';
  const copy = (v: string) =>
    v && (
      <button key={v} title="点击复制" onClick={() => run(n, 'copy', v)}>
        {v} <Copy />
      </button>
    );
  const link = (v: string) =>
    v && (
      <button onClick={() => run(n, 'link', v)}>
        {v} <ExternalLink />
      </button>
    );
  const sections = {
    节点概况: {
      状态: [n.isOnline ? '在线' : '离线', n.group, n.region, ...n.tags].join(' · '),
      运行时长: formatUptime(n.uptimeSec),
      最后上报: date(n.lastUpdated),
      系统: [n.os, n.arch, n.kernelVersion].join(' '),
      Agent: n.agentVersion,
      CPU: [n.cpuInfo, n.cpuCores + ' 核', pct(n.cpuPercent)].join(' · '),
      Load: n.loadAvgText,
      内存: size(n.ramUsedMb, n.ramTotalMb) + ' · ' + pct(n.ramPercent),
      Swap: size(n.swapUsedMb, n.swapTotalMb) + ' · ' + pct(n.swapPercent),
      磁盘: size(n.diskUsedMb, n.diskTotalMb) + ' · ' + pct(n.diskPercent),
      '进程 / TCP / UDP': [n.processes, n.tcpConn, n.udpConn].join(' / '),
    },
    网络与流量: {
      IPv4: copy(n.ipv4),
      IPv6: copy(n.ipv6),
      实时速率: speed(n),
      本月累计: '↑ ' + bytes(n.netTxMonthlyBytes) + ' ↓ ' + bytes(n.netRxMonthlyBytes),
      月流量: traffic(n) + ' · ' + pct(n.trafficUsedPercent),
      计费方式:
        { total: '双向总计', max: '取单向最大', ul: '仅出站', dl: '仅入站' }[n.trafficCalcType] +
        ' · 每月 ' +
        n.resetDay +
        ' 日重置',
      超额处理:
        { none: '仅告警', throttle: '限速', shutdown: '停机' }[n.trafficOverageAction] +
        (n.trafficThrottleKbps ? ' ' + n.trafficThrottleKbps + ' kb/s' : ''),
      ...Object.fromEntries(
        [n.threeNet.ct, n.threeNet.cu, n.threeNet.cm, n.threeNet.bd].map((s) => [
          s.label,
          formatPingMs(s) + (s.disabled ? '' : ' · 丢包 ' + pct(s.lossPercent)),
        ]),
      ),
      异常: n.degradedReasons.map((r) => r.detail || r.label).join('\n'),
    },
    DDNS: d
      ? {
          域名: d.domains.map(copy),
          状态: [
            d.enabled ? '启用' : '停用',
            d.ipDrifted ? 'IP 已漂移' : '未检测到漂移',
            d.lastStatus === 'error' || d.lastStatus === 'failed' ? '同步失败' : '',
            d.lastError,
          ]
            .filter(Boolean)
            .join(' · '),
          记录: [
            { both: 'IPv4+IPv6', A: 'IPv4', AAAA: 'IPv6' }[d.recordTypes],
            'TTL ' + d.ttl,
            d.proxied ? '代理' : '直连',
          ].join(' · '),
          上次同步: date(d.lastSyncedAt),
          'IPv4 同步 → 当前': (d.lastSyncedIpv4 || '—') + ' → ' + (n.ipv4 || '—'),
          'IPv6 同步 → 当前': (d.lastSyncedIpv6 || '—') + ' → ' + (n.ipv6 || '—'),
        }
      : { 状态: '未配置' },
    '费用与资产 · CMDB': {
      价格: cost(n),
      到期日: n.expireDate,
      自动续费: n.autoRenewal ? '开启' : '关闭',
      厂商: a.provider,
      实例: a.instanceId,
      用途: a.purpose,
      'SSH 别名': a.sshAlias,
      主机: a.sshHost,
      端口: a.sshPort,
      用户: a.sshUser,
      控制面板: link(a.panelUrl),
      续费链接: link(a.renewalUrl),
      备注: n.note,
    },
  };
  return (
    <Modal title={n.name} close={close} drawer>
      {extra}
      <div className="scroll">
        {Object.entries(sections).map(([title, rows]) => (
          <section key={title}>
            <h3>{title}</h3>
            {Object.entries(rows).map(([k, v]) => (
              <div className="field" key={k}>
                <span>{k}</span>
                <div>{v || '—'}</div>
              </div>
            ))}
          </section>
        ))}
      </div>
      <footer>
        <Buttons node={n} run={run} wide />
      </footer>
    </Modal>
  );
}
