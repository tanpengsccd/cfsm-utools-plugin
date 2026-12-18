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
function Highlight({ name, query }: { name: string; query: string }) {
  const word = query
    .toLowerCase()
    .split(/\s+/)
    .find((w) => w && name.toLowerCase().includes(w));
  if (!word) return name;
  const i = name.toLowerCase().indexOf(word);
  return (
    <>
      {name.slice(0, i)}
      <mark>{name.slice(i, i + word.length)}</mark>
      {name.slice(i + word.length)}
    </>
  );
}
export function Card({
  node: n,
  run,
  query,
  active,
  select,
  preferred,
}: Props & {
  query: string;
  active: boolean;
  select: () => void;
  preferred: PluginConfig['preferredIpVersion'];
}) {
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
      onClick={select}
      onFocus={select}
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest('button')) run(n, 'details');
      }}
    >
      <header>
        <i title={n.isOnline ? '在线' : '离线'} className={n.isOnline ? 'good' : 'bad'} />
        <strong title={n.name}>
          <Highlight name={n.name} query={query} />
        </strong>
        <small>{[n.region, n.group].filter(Boolean).join(' · ')}</small>
        {!n.isOnline && <small className="bad">离线</small>}
        {isExpiringServer(n) && (
          <small className={expiry.level === 'warning' ? 'warn' : 'bad'}>
            {(n.daysUntilExpire ?? 0) > 0 ? n.daysUntilExpire + '天到期' : expiry.text}
          </small>
        )}
        {isHighTrafficServer(n) && <small className="bad">流量{pct(n.trafficUsedPercent, 0)}</small>}
        {n.ddns?.ipDrifted && <small className="warn">DDNS漂移</small>}
      </header>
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
          {!isExpiringServer(n) && n.daysUntilExpire !== null ? ' · ' + n.daysUntilExpire + '天' : ''}
        </span>
        <Buttons node={n} run={run} />
      </footer>
    </article>
  );
}

export function Detail({ node: n, run, close, toast }: Props & { close: () => void; toast: string }) {
  const a = n.assetMeta,
    d = n.ddns;
  const date = (t: number) => (t ? new Date(t).toLocaleString() : '—');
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
      计费方式: n.trafficCalcType + ' · 每月 ' + n.resetDay + ' 日重置',
      超额处理: n.trafficOverageAction + (n.trafficThrottleKbps ? ' ' + n.trafficThrottleKbps + ' kb/s' : ''),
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
            d.ipDrifted ? 'IP 漂移' : '未检测到漂移',
            d.lastStatus,
            d.lastError,
          ]
            .filter(Boolean)
            .join(' · '),
          记录: [d.recordTypes, 'TTL ' + d.ttl, d.proxied ? '代理' : '直连'].join(' · '),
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
      {toast && <output>{toast}</output>}
    </Modal>
  );
}
