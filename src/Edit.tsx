import { useState, useEffect } from 'react';
import { normalizeServerItem } from './lib/normalizer';
import { getBridge } from './lib/mockBridge';
import { validateAssetMetaPatch, validateServerPatch, ALLOWED_BILLING_CYCLES } from './lib/validators';
import { Modal } from './Settings';
import { Apply, Check, Choices, Groups, Chips, TaskButton, type Target } from './Controls';
import type { ServerPatchPayload, AssetMetaPatch } from './types/cfsm';

type Key = Exclude<keyof ServerPatchPayload, 'asset_meta'> | keyof AssetMetaPatch;
type Values = Partial<Record<Key, string>>;
const switches = {
  is_hidden: '隐藏节点',
  offline_notify_disabled: '禁用离线通知',
  auto_renewal: '自动续费',
  auto_update: '自动更新',
};
const assets = {
  provider: '服务商',
  instance_id: '实例 ID',
  purpose: '用途',
  ssh_alias: 'SSH 别名',
  ssh_host: 'SSH 主机',
  ssh_port: 'SSH 端口',
  ssh_user: 'SSH 用户',
  panel_url: '控制台 URL',
  renewal_url: '续费 URL',
  extra: '扩展 JSON',
};
const tabs = ['基础信息', '财务与流量', '探针与测速', 'CMDB 资产'];
const keys = <T extends object>(v: T) => Object.keys(v) as (keyof T)[];
const on = (v: unknown) => ['1', 'true'].includes(String(v));

export function EditServerDrawer(t: Target) {
  const [initial, init] = useState<Values>();
  const [failed, fail] = useState(false);
  const [draft, set] = useState<Values>({});
  const [tab, select] = useState(0);
  const [confirm, ask] = useState(false);
  const { read, node } = t;
  useEffect(() => {
    let live = true;
    // StrictMode 探测挂载结束后再请求，避免重复读取详情。
    queueMicrotask(async () => {
      if (!live) return;
      const data = await t.request('查看配置', () => getBridge().getServerDetail(node.id), true);
      if (!live) return;
      if (!data) {
        fail(true);
        return;
      }
      const raw = data.server,
        meta = data.asset_meta || {};
      const values: Values = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v ?? '')]));
      keys(assets).forEach((k) => (values[k] = String(meta[k] ?? '')));
      values.tags = normalizeServerItem(raw).tags.join(', ');
      values.extra =
        typeof meta.extra === 'string' ? meta.extra : JSON.stringify(meta.extra ?? null, null, 2);
      if (meta.extra == null) values.extra = '';
      keys(switches).forEach((k) => (values[k] = String(on(raw[k]))));
      init(values);
      set(values);
    });
    return () => {
      live = false;
    };
  }, [node.id]);
  const limit = Number(draft.traffic_limit) > 0;
  function change(k: Key, v: string) {
    const next = { ...draft, [k]: v };
    if (
      k === 'traffic_limit' &&
      !(Number(v) > 0) &&
      draft.traffic_overage_action &&
      draft.traffic_overage_action !== 'none'
    )
      next.traffic_overage_action = 'none';
    set(next);
  }
  const patch: Record<string, unknown> = {},
    meta: Record<string, unknown> = {};
  if (initial)
    for (const k of keys(draft)) {
      if ((initial[k] ?? '') === (draft[k] ?? '')) continue;
      if (k in assets) meta[k] = draft[k];
      else patch[k] = k in switches ? on(draft[k]) : draft[k];
    }
  if ('extra' in meta) meta.replace_extra = true;
  if (patch.traffic_overage_action === 'throttle') patch.traffic_throttle_kbps = draft.traffic_throttle_kbps;
  const asset = validateAssetMetaPatch(meta);
  if (Object.keys(meta).length) patch.asset_meta = asset.value;
  const valid = validateServerPatch(patch);
  const disabled = !initial || !asset.ok || !valid.ok || !Object.keys(patch).length;
  const shutdown = patch.traffic_overage_action === 'shutdown';
  const correction = 'rx_correction' in patch || 'tx_correction' in patch;
  async function save() {
    if (!valid.value || read) return;
    const result = await t.request('保存修改', () => getBridge().updateServer(node.id, valid.value!));
    ask(false);
    if (result) {
      t.close();
      t.refresh();
      t.notify('节点已更新');
    }
  }
  function field(k: Key, label: string, options?: readonly (string | number)[], type = 'text') {
    const props = {
      value: draft[k] ?? '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
        change(k, e.target.value),
    };
    return (
      <label key={k}>
        {label}
        {options && !read ? (
          <select {...props} disabled={k === 'traffic_overage_action' && !limit}>
            {!options.some((v) => String(v) === props.value) && (
              <option value={props.value}>{props.value || '默认'}</option>
            )}
            {k === 'traffic_overage_action' ? (
              <>
                <option value="none">none · 仅告警</option>
                <option value="throttle">throttle · 限速</option>
                <option value="shutdown">shutdown · 超限关机</option>
              </>
            ) : (
              <Choices items={options} />
            )}
          </select>
        ) : k === 'note' || k === 'extra' ? (
          <textarea
            {...props}
            rows={k === 'extra' ? 5 : 2}
            maxLength={k === 'note' ? 500 : undefined}
            readOnly={read}
          />
        ) : (
          <input {...props} type={type} readOnly={read} list={k === 'server_group' ? 'groups' : undefined} />
        )}
      </label>
    );
  }
  const tags = [
    ...new Set(
      draft.tags
        ?.split(/[,，]/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  return (
    <Modal drawer title={'节点配置 · ' + node.name} close={t.close}>
      <div className="tabs">
        {tabs.map((label, i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => select(i)}>
            {label}
          </button>
        ))}
      </div>
      <div className="scroll stack" key={tab}>
        {!initial ? (
          <div className="summary">
            {failed ? '详情加载失败，请关闭后重试' : '正在读取节点配置…'}
            {!failed && <div className="skeleton" />}
          </div>
        ) : (
          <>
            {tab === 0 && (
              <>
                <Groups items={t.groups} />
                <div className="fields">
                  {field('name', '节点名称')}
                  {field('server_group', '分组')}
                  {field('region', '地区覆盖')}
                  {field('tags', '标签（逗号分隔，最多 12 个）')}
                </div>
                <Chips
                  items={tags}
                  remove={read ? undefined : (v) => change('tags', tags.filter((i) => i !== v).join(', '))}
                />
                {field('note', '备注')}
                <div className="fields">
                  {keys(switches).map((k) => (
                    <Check
                      key={k}
                      read={read}
                      on={on(draft[k])}
                      label={
                        switches[k] +
                        (k === 'is_hidden' && !read ? (on(draft[k]) ? ' · 取消隐藏' : ' · 重新隐藏') : '')
                      }
                      set={(v) => change(k, String(v))}
                    />
                  ))}
                </div>
              </>
            )}
            {tab === 1 && (
              <>
                <div className="fields">
                  {field('currency', '货币', [
                    'CNY',
                    'USD',
                    'EUR',
                    'HKD',
                    'JPY',
                    'GBP',
                    'AUD',
                    'CAD',
                    'SGD',
                    'TWD',
                  ])}
                  {field('price', '价格')}
                  {field('billing_cycle', '计费周期', [...ALLOWED_BILLING_CYCLES])}
                  {field('expire_date', '到期日', undefined, 'date')}
                  {field('traffic_limit', '月流量上限（GB）')}
                  {field('traffic_calc_type', '计费方式', ['total', 'ul', 'dl', 'max'])}
                  {field('reset_day', '重置日（0–31）')}
                  {field('traffic_alert_percent', '流量告警 %')}
                  {field('traffic_overage_action', '超限策略', ['none', 'throttle', 'shutdown'])}
                  {!limit ? (
                    <span className="warn">请先设置月流量上限</span>
                  ) : (
                    draft.traffic_overage_action === 'throttle' &&
                    field('traffic_throttle_kbps', '限速（kb/s）')
                  )}
                </div>
                <div className="fields">
                  {field('rx_correction', '入站流量修正值（GB）')}
                  {field('tx_correction', '出站流量修正值（GB）')}
                </div>
                <span>用于调整统计偏移，CFSM 无一键清零接口</span>
              </>
            )}
            {tab === 2 && (
              <>
                <div className="fields">
                  {field('collect_interval', '采集间隔（秒）', [0, 1, 2, 5, 10])}
                  {field('report_interval', '上报间隔（秒）', [30, 60, 120, 180])}
                  {field('connection_mode', '连接模式', ['auto', 'http'])}
                  {field('wss_report_interval', 'WSS 间隔（秒）', [1, 2, 3, 4, 5])}
                  {field('ping_mode', 'Ping 模式', ['tcp', 'icmp'])}
                  {field('interface', '网卡名')}
                </div>
                <details>
                  <summary>单机自定义测速目标覆盖</summary>
                  <div className="fields">
                    {(
                      [
                        'custom_ct',
                        'custom_cu',
                        'custom_cm',
                        'custom_bd',
                        'node_1',
                        'node_2',
                        'node_3',
                        'node_4',
                      ] as const
                    ).map((k, i) => field(k, ['CT', 'CU', 'CM', 'BGP'][i] || 'Node ' + (i - 3)))}
                  </div>
                </details>
              </>
            )}
            {tab === 3 && (
              <>
                <div className="fields">
                  {keys(assets)
                    .filter((k) => k !== 'extra')
                    .map((k) => field(k, assets[k]))}
                </div>
                {field('extra', assets.extra)}
              </>
            )}
          </>
        )}
      </div>
      {read ? (
        <footer className="warning">
          当前为只读模式，配置仅供查看 <Apply base={t.base} />
        </footer>
      ) : (
        <footer>
          <span className="bad">{asset.firstError || valid.firstError}</span>
          {shutdown || correction ? (
            <button className="primary" disabled={disabled} onClick={() => ask(true)}>
              保存修改
            </button>
          ) : (
            <TaskButton disabled={disabled} run={save}>
              保存修改
            </TaskButton>
          )}
        </footer>
      )}
      {confirm && (
        <Modal title="确认高影响修改" close={() => ask(false)}>
          <div className="scroll stack">
            <div className="risk">
              {node.name} · {shutdown && '超限关机将中断节点上的所有服务。'}
              {correction && '流量修正将改变统计值，可能触发流量告警或超限策略。'}
            </div>
          </div>
          <footer>
            <button onClick={() => ask(false)}>取消</button>
            <TaskButton className="danger" run={save}>
              确认修改
            </TaskButton>
          </footer>
        </Modal>
      )}
    </Modal>
  );
}
