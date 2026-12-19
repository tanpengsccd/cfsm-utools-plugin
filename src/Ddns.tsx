import { useState } from 'react';
import { getBridge } from './lib/mockBridge';
import { validateDdnsConfig, parseDdnsDomains } from './lib/validators';
import { Modal } from './Settings';
import { Check, Choices, TaskButton, Chips, type Target, type Tools } from './Controls';
import type { DdnsRecordTypes } from './types/cfsm';

export async function sync(t: Tools, id?: string) {
  const r = await t.request(id ? '立即同步' : '全量 DDNS', () =>
    getBridge().syncDdns(id ? { serverId: id, force: true } : { force: true }),
  );
  if (!r) return;
  t.close();
  t.refresh();
  t.notify(
    `同步 ${r.syncedCount} · 变更 ${r.changedCount} · 失败 ${r.failedCount} · 跳过 ${r.skippedCount} ${r.items.find((i) => i.error)?.error || ''}`,
  );
}
export function QuickDdnsModal(t: Target) {
  const { ipv4, ipv6, ddns: d, id, name } = t.node;
  const [enabled, toggle] = useState(!!d?.enabled);
  const [raw, type] = useState(d?.domains.join(', ') || '');
  const [proxied, proxy] = useState(!!d?.proxied);
  const [ttl, time] = useState(String(d?.ttl || 1));
  const [zone_id, zone] = useState(d?.zoneId || '');
  const [record_types, record] = useState<DdnsRecordTypes>(d?.recordTypes || 'both');
  const [busy, set] = useState(false);
  const domains = parseDdnsDomains(raw);
  const check = validateDdnsConfig({
    enabled,
    domains,
    proxied,
    ttl: ttl ? Number(ttl) : undefined,
    zone_id,
    record_types,
  });
  return (
    <Modal title={'快捷 DDNS · ' + name} close={t.close}>
      <div className="scroll stack">
        <div className={d?.ipDrifted ? 'warning' : 'summary'}>
          {d?.lastStatus || '未同步'} · {d?.ipDrifted ? 'IP 已漂移' : '未发现漂移'} {d?.lastError}
          <br />
          DNS → 节点 IPv4　{d?.lastSyncedIpv4 || '—'} → {ipv4 || '—'}
          <br />
          DNS → 节点 IPv6　{d?.lastSyncedIpv6 || '—'} → {ipv6 || '—'}
        </div>
        <div className="fields">
          <Check label="启用 DDNS" on={enabled} set={toggle} />
          <Check label="小黄云代理" on={proxied} set={proxy} />
        </div>
        <label>
          域名（FQDN，最多 20 个）
          <textarea value={raw} placeholder="panel.example.com" onChange={(e) => type(e.target.value)} />
        </label>
        <Chips items={domains} remove={(v) => type(domains.filter((i) => i !== v).join(', '))} />
        <div className="fields">
          <label>
            记录类型
            <select value={record_types} onChange={(e) => record(e.target.value as DdnsRecordTypes)}>
              <Choices items={['A', 'AAAA', 'both']} />
            </select>
          </label>
          <label>
            TTL
            <input disabled={proxied} value={proxied ? '1' : ttl} onChange={(e) => time(e.target.value)} />
          </label>
        </div>
        {proxied && <div className="warning">小黄云代理要求 TTL 为 1（Auto）</div>}
        <label>
          Zone ID 覆盖
          <input value={zone_id} onChange={(e) => zone(e.target.value)} />
        </label>
      </div>
      <footer>
        <span className="bad">{check.firstError}</span>
        <TaskButton
          className="applyToken"
          disabled={busy}
          run={async () => {
            set(true);
            await sync(t, id);
            set(false);
          }}
        >
          立即同步
        </TaskButton>
        <TaskButton
          disabled={!check.ok || busy}
          run={async () => {
            set(true);
            const data = await t.request('保存配置', () => getBridge().updateServerDdns(id, check.value!));
            if (data) {
              t.close();
              t.refresh();
              t.notify('DDNS 已保存');
            }
            set(false);
          }}
        >
          保存配置
        </TaskButton>
      </footer>
    </Modal>
  );
}
