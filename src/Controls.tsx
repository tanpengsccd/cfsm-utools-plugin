import { createContext, useState, type ReactNode } from 'react';
import { buildAdminDeepLink, buildTokenApplyUrl } from './lib/format';
import { getBridge } from './lib/mockBridge';
import type { BridgeResult, ServerCardItem, TokenMeta, TokenScope } from './types/cfsm';
export const TopDialog = createContext<React.Dispatch<React.SetStateAction<HTMLDialogElement[]>>>(() => {});
export type Tools = {
  base: string;
  read: boolean;
  groups: string[];
  close: () => void;
  notify: (msg: string) => void;
  request: <T>(
    label: string,
    call: () => Promise<BridgeResult<T>>,
    inspect?: boolean,
  ) => Promise<T | undefined>;
  refresh: () => void;
};
export type Target = Tools & { node: ServerCardItem };
export function TokenInfo({ meta, scope = meta?.scope }: { meta?: TokenMeta | null; scope?: TokenScope }) {
  return (
    <span>
      {[
        scope === 'full' ? '完整读写 full' : scope === 'read' ? '只读 read' : '待识别',
        meta?.name,
        meta?.tokenPrefix,
        meta?.expiresAt && '有效期至 ' + meta.expiresAt,
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
}
export function Apply({ base, short = false }: { base: string; short?: boolean }) {
  const url = buildTokenApplyUrl(base, { scope: 'full', name: 'uTools CFSM Write' });
  return (
    <button
      type="button"
      disabled={!url}
      className={short ? 'applyToken' : 'primary'}
      onClick={() => getBridge().openExternal(url)}
    >
      {short ? '' : '去面板'}申请读写 Token ↗
    </button>
  );
}
const links = {
  security: '安全 / 改密 / Passkey',
  api_tokens: 'API Token 与 OAuth',
  cloudflare: 'Cloudflare 与 Turnstile',
  notifications: '通知与告警',
  audit: '审计日志',
  database: '数据库备份与清历史',
  themeStore: '主题商店',
};
export function WebLinks({ base }: { base: string }) {
  return (
    <div className="fields">
      {(Object.keys(links) as (keyof typeof links)[]).map((k) => (
        <button
          type="button"
          key={k}
          disabled={!buildAdminDeepLink(base, k)}
          onClick={() => getBridge().openExternal(buildAdminDeepLink(base, k))}
        >
          {links[k]} ↗
        </button>
      ))}
    </div>
  );
}
const choiceLabels = new Map(
  Object.entries({
    month: '月付',
    quarter: '季付',
    half_year: '半年付',
    year: '年付',
    two_years: '两年付',
    three_years: '三年付',
    four_years: '四年付',
    five_years: '五年付',
    total: '双向总计',
    ul: '仅出站',
    dl: '仅入站',
    max: '取最大单向',
    'current-user': '当前用户',
    'cfsm-user': '专用 cfsm 用户',
    A: '仅 IPv4 (A)',
    AAAA: '仅 IPv6 (AAAA)',
    both: '双栈 (A + AAAA)',
    none: '仅告警',
    throttle: '限速',
    shutdown: '超限关机',
    0: '自动',
  }),
);

export function choiceLabel(value: string | number) {
  return choiceLabels.get(String(value)) ?? String(value);
}

export function Choices({ items }: { items: readonly (string | number)[] }) {
  return items.map((i) => (
    <option key={i} value={i}>
      {choiceLabel(i)}
    </option>
  ));
}
export function Check({
  label,
  on,
  set,
  read,
}: {
  label: string;
  on: boolean;
  set: (v: boolean) => void;
  read?: boolean;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={on}
        disabled={read}
        readOnly={read}
        onChange={(e) => set(e.target.checked)}
      />
      {label}
    </label>
  );
}
export function Groups({ items }: { items: string[] }) {
  return (
    <datalist id="groups">
      {items.map((g) => (
        <option key={g}>{g}</option>
      ))}
    </datalist>
  );
}
export function Chips({ items, remove }: { items: string[]; remove?: (v: string) => void }) {
  return (
    <div className="wrap">
      {items.map((v) =>
        remove ? (
          <button key={v} className="chip" onClick={() => remove(v)}>
            {v} ×
          </button>
        ) : (
          <span key={v} className="chip">
            {v}
          </span>
        ),
      )}
    </div>
  );
}
export function TaskButton({
  children,
  run,
  disabled,
  className = 'primary',
}: {
  children: ReactNode;
  run: () => Promise<void>;
  disabled?: boolean;
  className?: string;
}) {
  const [busy, set] = useState(false);
  return (
    <button
      className={className}
      disabled={busy || disabled}
      onClick={async () => {
        set(true);
        try {
          await run();
        } finally {
          set(false);
        }
      }}
    >
      {busy ? '处理中…' : children}
    </button>
  );
}
