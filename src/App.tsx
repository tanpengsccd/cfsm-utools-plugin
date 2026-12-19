import { createPortal } from 'react-dom';
import { TopDialog } from './Controls';
import { useManagement } from './Management';
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { X, Monitor, Moon, Sun, Settings2, Search, RefreshCw, ArrowDownWideNarrow } from 'lucide-react';
import { getBridge, isMockBridge } from './lib/mockBridge';
import { normalizeSnapshot, computeFleetStats } from './lib/normalizer';
import { buildSearchIndex, searchServers, buildPushIndex, extractQueryFromEnterPayload } from './lib/search';
import {
  formatRelativeTime,
  resolvePrimaryIp,
  formatSshCommand,
  resolveServerPanelUrl,
  resolveSshTarget,
} from './lib/format';
import type { PluginConfig, QuickFilterKey, SortKey, DefaultActionKey } from './types/cfsm';
import type { PendingSelection } from './types/bridge';
import { Settings, actions, themes, hint, connectionError } from './Settings';
import { Card, Detail, type Run } from './Server';
const placeholder = '搜节点名 / 拼音 / 分组 / IP / DDNS / 厂商 / 备注...';
const sorts = {
  smart: '智能相关性',
  cpu: 'CPU ↓',
  ram: '内存 ↓',
  traffic: '月流量 ↓',
  expire: '到期 ↑',
  latency: '延迟 ↑',
};
const shortcuts: Record<string, DefaultActionKey> = {
  c: 'copy-ip',
  s: 'copy-ssh',
  o: 'open-panel',
  t: 'open-ssh',
  i: 'details',
};
const ready = (c: PluginConfig) => Boolean(c.baseUrl && c.apiToken);
// 各个宿主能力独立降级，避免单个旧接口阻断后续生命周期注册。
function hostCall<A extends unknown[], R>(method: ((...args: A) => R) | undefined, ...args: A) {
  try {
    if (typeof method === 'function') return method.apply(window.utools, args);
  } catch {
    return undefined;
  }
}
const dark = () =>
  hostCall(window.utools?.isDarkColors) ??
  window.matchMedia?.('(prefers-color-scheme: dark)').matches ??
  false;
function Age({ time }: { time?: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!time) return;
    const elapsed = Math.max(0, Date.now() - time);
    const unit = elapsed < 60000 ? 1000 : elapsed < 3600000 ? 60000 : 3600000;
    const id = window.setTimeout(() => tick(Date.now()), unit - (elapsed % unit));
    return () => clearTimeout(id);
  }, [time, now]);
  return formatRelativeTime(time);
}
function PreloadDiagnostic() {
  const u = window.utools;
  return (
    <div className="app">
      <section className="empty welcome" role="alert">
        <h2>Preload 桥接未加载</h2>
        <p>uTools {hostCall(u?.getAppVersion) || '版本未知'} · 无法读取本机配置和节点快照</p>
        <pre>{window.__cfsmPreloadError || '未收到 preload.js 的初始化信息'}</pre>
        <p>请确认 dist 目录包含 preload.js 和 package.json，重新加载 dist/plugin.json。</p>
        <p>若仍未恢复，请在插件开发者工具的控制台检查加载错误。</p>
      </section>
    </div>
  );
}

export default function App() {
  if (!window.cfsmBridge && !isMockBridge()) return <PreloadDiagnostic />;
  return <Dashboard />;
}

function Dashboard() {
  const bridge = getBridge(),
    mock = isMockBridge(),
    u = window.utools;
  const [config, setConfig] = useState(() => bridge.loadConfig());
  const [snapshot, cache] = useState(() => {
    const s = bridge.loadSnapshot();
    return ready(config) && s?.sourceBaseUrl === config.baseUrl ? s : null;
  });
  const [query, setQuery] = useState(''),
    [filter, filterBy] = useState<QuickFilterKey>('all'),
    [group, setGroup] = useState(''),
    [sort, order] = useState<SortKey>('smart');
  const [selected, select] = useState(''),
    [detail, expand] = useState(false),
    [settings, configure] = useState(false),
    [guide, showGuide] = useState(false);
  const [busy, loading] = useState(false),
    [unchanged, mark] = useState(false),
    [error, fail] = useState(''),
    [toast, say] = useState('');
  const [system, setDark] = useState(dark),
    [visible, show] = useState(true);
  const resolvedTheme = config.theme === 'system' ? (system ? 'dark' : 'light') : config.theme;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.style.colorScheme;
    root.style.colorScheme = resolvedTheme;
    root.dataset.theme = resolvedTheme;
    return () => {
      root.style.colorScheme = previous;
      delete root.dataset.theme;
    };
  }, [resolvedTheme]);
  const searchInput = useRef<HTMLInputElement>(null);
  const timer = useRef<number>(undefined),
    hidden = useRef(false),
    pending = useRef(false);
  const refreshSeqRef = useRef(0);
  const grid = useRef<HTMLDivElement>(null);
  const allNodes = useMemo(() => normalizeSnapshot(snapshot), [snapshot]);
  const nodes = useMemo(
    () => allNodes.filter((n) => config.showHiddenServers || !n.isHidden),
    [allNodes, config.showHiddenServers],
  );
  const hiddenCount = allNodes.length - nodes.length;
  const index = useMemo(() => {
    let entries: ReturnType<typeof buildSearchIndex> | undefined;
    return () => (entries ??= buildSearchIndex(allNodes));
  }, [allNodes]);
  useLayoutEffect(() => bridge.onBackgroundSnapshot?.(cache), [bridge]);
  useEffect(() => {
    if (snapshot && !snapshot.searchIndex && bridge.saveSearchCache) {
      bridge.saveSearchCache(buildPushIndex(index()), snapshot);
    }
  }, [bridge, snapshot, index]);
  const stats = useMemo(() => computeFleetStats(nodes), [nodes]);
  const [dialogs, setDialogs] = useState<HTMLDialogElement[]>([]);
  const top = dialogs.at(-1);
  const [token, prefill] = useState<string>();
  const manage = useManagement({
    config,
    all: allNodes,
    select,
    notify,
    downgrade: () =>
      setConfig((c) => ({
        ...c,
        tokenScope: 'read',
        tokenMeta: c.tokenMeta
          ? { ...c.tokenMeta, scope: 'read', canMutate: false, canManageCredentials: false }
          : null,
      })),
    filtered: !!query || !!group || filter !== 'all',
    reset: () => {
      reset();
      hostCall(u?.setSubInputValue, '');
    },
    replace: (value) => {
      prefill(value);
      configure(true);
    },
    refresh: () => void refresh(true, true),
    created: (server) => {
      if (!server.id || !snapshot) return void refresh(true, true);
      cache((s) => {
        if (!s || s.rawServers.some((n) => n.id === server.id)) return s;
        const rawServers = [...s.rawServers, server];
        return { ...s, rawServers, meta: { ...s.meta, total: rawServers.length }, searchIndex: undefined };
      });
    },
    deleted: (id) => {
      if (focusedId.current === id) expand(false);
      cache((s) => {
        if (!s) return s;
        const rawServers = s.rawServers.filter((n) => String(n.id) !== id);
        return {
          ...s,
          rawServers,
          meta: { ...s.meta, total: rawServers.length },
          ddnsItems: s.ddnsItems.filter((d) => String(d.server_id) !== id),
          searchIndex: undefined,
        };
      });
    },
  });
  const matches = useMemo(
    () =>
      searchServers(query ? index() : nodes, { query, filter, sort, includeHidden: config.showHiddenServers })
        .filter((m) => !group || m.server.group === group)
        .map((m) => m.server),
    [nodes, index, query, filter, group, sort, config.showHiddenServers],
  );
  const list = manage.sorting ?? matches;
  const firstRun = guide || !ready(config);
  const current = firstRun ? undefined : (list.find((n) => n.id === selected) ?? list[0]);
  const focusedId = useRef(current?.id);
  useLayoutEffect(() => {
    focusedId.current = current?.id;
  }, [current?.id]);
  const chips = [
    ['all', '全部', stats.total],
    ['online', '在线', stats.online],
    ['offline', '离线', stats.offline],
    ['expiring', '即将到期', stats.expiring],
    ['high-traffic', '高流量', stats.highTraffic],
    ['drifted', 'DDNS漂移', stats.drifted],
  ] as const;
  const Theme = { system: Monitor, light: Sun, dark: Moon }[config.theme] ?? Monitor;
  function notify(msg: string) {
    if (hidden.current) return;
    clearTimeout(timer.current);
    say(msg);
    timer.current = window.setTimeout(() => say(''), 1800);
  }
  function reset(q = '') {
    setQuery(q);
    filterBy('all');
    setGroup('');
    select('');
    expand(false);
  }
  async function refresh(force: boolean, quiet = false) {
    if (!force && (hidden.current || pending.current)) return;
    const seq = ++refreshSeqRef.current;
    pending.current = true;
    loading(true);
    mark(false);
    fail('');
    try {
      const r = await bridge.fetchSnapshot({ force });
      if (seq !== refreshSeqRef.current) return;
      if (r.ok) {
        if (r.tokenMeta && r.tokenMeta.scope !== 'unknown')
          setConfig((c) => ({ ...c, tokenMeta: r.tokenMeta, tokenScope: r.tokenMeta?.scope }));
        if (r.snapshot) {
          if (focusedId.current) select(focusedId.current);
          cache(r.snapshot);
        }
        mark(r.notModified);
        if (r.warnings?.length)
          fail(
            r.warnings
              .map((w) =>
                w.startsWith('DDNS') ? 'DDNS 同步失败，已保留缓存' : '快照写入失败，请检查本机文件权限',
              )
              .join(' · '),
          );
        else if (force && !quiet) notify(r.notModified ? '304 未变更' : '已更新节点快照');
      } else fail(connectionError(r));
    } catch {
      if (seq === refreshSeqRef.current) fail(hint());
    } finally {
      if (seq === refreshSeqRef.current) {
        pending.current = false;
        loading(false);
      }
    }
  }
  function saved(c: PluginConfig) {
    const changed =
      c.baseUrl !== config.baseUrl ||
      c.apiToken !== config.apiToken ||
      c.customUserAgent !== config.customUserAgent;
    prefill(undefined);
    setConfig(c);
    configure(false);
    showGuide(false);
    notify('设置已保存');
    if (changed) {
      manage.resetSession();
      reset();
      cache(null);
      bridge.clearCache();
    }
    if (!ready(config) || !snapshot) setupSearch('', false);
    void refresh(true);
  }
  const run: Run = async (n, key, value) => {
    if (key === 'details') {
      if (manage.sorting) return;
      expand(true);
      return;
    }
    try {
      let message = '';
      if (key === 'open-panel' || key === 'link') {
        const r = bridge.openExternal(value || resolveServerPanelUrl(n, config.baseUrl));
        if (!r.ok) return notify(r.message || hint(r.errorCode));
        message = '已打开链接';
      } else if (key === 'open-ssh') {
        const r = await bridge.openSshTerminal(resolveSshTarget(n, config.preferredIpVersion));
        if (!r.ok || !(r.launched || r.copied)) return notify(r.message);
        message = r.message;
      } else {
        const domain = n.ddns?.domains[0];
        const text =
          value ??
          (key === 'copy-ssh'
            ? formatSshCommand(n, config.preferredIpVersion)
            : key === 'copy-ddns'
              ? domain
              : resolvePrimaryIp(n, config.preferredIpVersion) || domain);
        if (!text) return notify('节点未配置对应地址');
        if (key === 'copy-ssh' && !/^ssh (?:-p \d+ )?(?!-)[\w.:@-]+$/.test(text))
          return notify(hint('INVALID_SSH_TARGET'));
        if (!bridge.copyText(text)) return notify('复制失败');
        message = '已复制 ' + text;
      }
      notify(message);
      if (!hidden.current && config.autoHideAfterAction) hostCall(u?.hideMainWindow);
    } catch {
      notify('操作失败，请检查系统权限');
    }
  };
  function enter(code: string, type: string, payload: unknown, item?: PendingSelection) {
    manage.clipboard();
    manage.close();
    prefill(undefined);
    hidden.current = false;
    show(true);
    setDark(dark());
    configure(code === 'cfsm-settings' || (ready(config) && item?.action === 'open-settings'));
    if (
      (code !== 'cfsm-search' && code !== 'cfsm-quick-search') ||
      !ready(config) ||
      item?.action === 'open-settings'
    ) {
      hostCall(u?.removeSubInput);
      return;
    }
    const fresh = item ? bridge.loadSnapshot() : null;
    const active = fresh?.sourceBaseUrl === config.baseUrl ? fresh : snapshot;
    if (active !== snapshot) cache(active);
    const available =
      active === snapshot
        ? nodes
        : normalizeSnapshot(active).filter((n) => config.showHiddenServers || !n.isHidden);
    const target = item?.serverId && available.find((n) => n.id === item.serverId);
    let initial = item?.query ?? extractQueryFromEnterPayload(type, payload);
    if (target && initial && !searchServers([target], { query: initial, includeHidden: true }).length)
      initial = '';
    reset(initial);
    if (target) {
      select(target.id);
      expand(true);
    }
    setupSearch(initial, Boolean(target));
    if (
      !manage.waiting &&
      config.tokenScope !== 'read' &&
      (!active || Date.now() - active.fetchedAt > config.refreshCooldownSec * 1000)
    )
      void refresh(false);
  }
  function setupSearch(initial: string, initializing: boolean) {
    hostCall(
      u?.setSubInput,
      ({ text }) => {
        if (initializing && text === initial) return;
        initializing = false;
        setQuery(text);
        select('');
        expand(false);
      },
      placeholder,
      true,
    );
    if (initial) hostCall(u?.setSubInputValue, initial);
  }
  // uTools 没有注销接口。稳定回调通过 ref 读取最新一次提交的索引和配置。
  const latest = useRef(enter);
  const dismiss = useRef(manage.close);
  useLayoutEffect(() => {
    latest.current = enter;
    dismiss.current = manage.close;
  });
  const registered = useRef(false);
  useLayoutEffect(() => {
    bridge.ensureMainPush?.();
    if (!u || registered.current) return;
    registered.current = true;
    // 冷启动时，选择和进入事件可能都早于 React 挂载。
    let early = bridge.consumePendingSelection?.();
    if (early) latest.current('cfsm-search', 'regex', early.query, early);
    hostCall(u.onPluginEnter, (a) => {
      const choice = bridge.consumePendingSelection?.() ?? early;
      early = null;
      latest.current(a.code, a.type, a.payload, choice ?? undefined);
    });
    hostCall(u?.onPluginOut, () => {
      early = null;
      hidden.current = true;
      dismiss.current();
      prefill(undefined);
      show(false);
      clearTimeout(timer.current);
      say('');
      configure(false);
      expand(false);
    });
  }, [bridge, u]);
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const sync = () => setDark(dark());
    media?.addEventListener('change', sync);
    window.addEventListener('focus', sync);
    return () => {
      media?.removeEventListener('change', sync);
      window.removeEventListener('focus', sync);
      clearTimeout(timer.current);
    };
  }, []);
  useLayoutEffect(() => {
    if (current === list[0]) {
      if (grid.current) grid.current.scrollTop = 0;
      return;
    }
    grid.current?.querySelector('[aria-current=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current?.id, list]);
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.isComposing || hidden.current || e.defaultPrevented) return;
      const k = e.key.toLowerCase(),
        mod = e.metaKey || e.ctrlKey;
      if (k === 'escape' && top) {
        e.preventDefault();
        e.stopImmediatePropagation();
        top.querySelector<HTMLButtonElement>('header button')?.click();
        return;
      }
      if (k === 'escape' && (settings || detail)) {
        e.preventDefault();
        settings ? configure(false) : expand(false);
        return;
      }
      if (settings || manage.content || (detail && !(mod && k === ','))) return;
      if (guide && k === 'escape') {
        e.preventDefault();
        showGuide(false);
        return;
      }
      const el = e.target as HTMLElement;
      if (el.isContentEditable || el.matches?.('input,textarea,select,[contenteditable=true]')) {
        if (el.matches?.('input[type=search]') && k === 'arrowdown') {
          e.preventDefault();
          grid.current?.focus();
        }
        return;
      }
      if (manage.sorting) {
        if (k === 'escape') {
          e.preventDefault();
          manage.cancel();
        }
        if (current && e.altKey && ['arrowup', 'arrowdown'].includes(k)) {
          e.preventDefault();
          manage.move(current, k === 'arrowup' ? -1 : 1);
        }
        if (!k.startsWith('arrow')) return;
      }
      if (e.altKey) return;
      if (firstRun && !(mod && k === ',')) return;
      if ((!mod && k === '/') || (mod && k === 'k')) {
        e.preventDefault();
        if (searchInput.current) searchInput.current.focus();
        else hostCall(u?.subInputFocus);
        return;
      }
      if (mod && k === ',') {
        e.preventDefault();
        configure(true);
        return;
      }
      if (k === 'r' && ready(config)) {
        e.preventDefault();
        void refresh(true);
        return;
      }
      if (!current) return;
      if (!mod && ['e', 'd', 'c', 's'].includes(k)) {
        e.preventDefault();
        if (k === 's') void run(current, 'copy-ssh');
        else manage.action(current, k === 'e' ? '编辑' : k === 'd' ? 'DDNS' : '安装命令');
        return;
      }
      if (mod && k === 'c' && !e.shiftKey && window.getSelection()?.toString()) return;
      if (!mod && !detail && k.startsWith('arrow')) {
        const cols = Number(getComputedStyle(grid.current!).getPropertyValue('--cols')) || 2;
        const delta: Record<string, number> = {
          arrowup: -cols,
          arrowdown: cols,
          arrowleft: -1,
          arrowright: 1,
        };
        e.preventDefault();
        grid.current?.focus({ preventScroll: true });
        select(list[Math.max(0, Math.min(list.length - 1, list.indexOf(current) + delta[k]))].id);
        return;
      }
      if (!mod && el.matches?.('button:focus-visible') && (k === 'enter' || k === ' ')) return;
      const action = mod ? shortcuts[k] : k === ' ' ? 'details' : k === 'enter' ? config.defaultAction : null;
      if (action) {
        e.preventDefault();
        if (action === 'details') expand(!detail);
        else void run(current, action);
      }
    }
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });
  return (
    <TopDialog.Provider value={setDialogs}>
      <div className="app" data-theme={resolvedTheme}>
        {!firstRun && !manage.sorting && (
          <div className="tools">
            {mock && (
              <div className="preview">
                <Search />
                <input
                  ref={searchInput}
                  aria-label="搜索节点"
                  type="search"
                  placeholder={placeholder}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    select('');
                    showGuide(false);
                  }}
                />
                {query && (
                  <button
                    aria-label="清空搜索"
                    onClick={() => {
                      setQuery('');
                      select('');
                      searchInput.current?.focus();
                    }}
                  >
                    <X />
                  </button>
                )}
                <small>演示数据</small>
                <button onClick={() => showGuide(true)}>引导</button>
              </div>
            )}
            <nav>
              <div className="strip">
                {chips.map(([key, label, count]) => (
                  <button
                    key={key}
                    className={key === 'offline' && count ? 'bad' : key === 'online' ? 'good' : ''}
                    aria-pressed={filter === key}
                    onClick={() => {
                      filterBy(filter === key ? 'all' : key);
                      select('');
                    }}
                  >
                    {label} <b>{count}</b>
                  </button>
                ))}
              </div>
              {manage.badge}
              <small className="age" title={unchanged ? '304 未变更' : '上次同步'}>
                {busy ? '刷新中' : unchanged ? '304 未变更' : visible && <Age time={snapshot?.fetchedAt} />}
              </small>
              <button
                title="强制刷新 · ⌘R"
                aria-label="强制刷新"
                disabled={!ready(config)}
                onClick={() => refresh(true)}
              >
                <RefreshCw className={busy ? 'spin' : ''} />
              </button>
              <button
                title={'主题 · ' + themes[config.theme]}
                aria-label="切换主题"
                onClick={() => {
                  const theme = ({ system: 'light', light: 'dark', dark: 'system' } as const)[config.theme];
                  const result = bridge.saveConfig({ theme });
                  if (result.ok) {
                    setConfig((c) => ({ ...c, theme }));
                    notify(themes[theme]);
                  } else notify(result.message || hint(result.errorCode));
                }}
              >
                <Theme />
              </button>
              <button title="设置 · ⌘," aria-label="设置" onClick={() => configure(true)}>
                <Settings2 />
              </button>
            </nav>
            <nav className="management">
              <div className="strip groups">
                {[['', stats.total], ...Object.entries(stats.groups)].map(([g, c]) => (
                  <button
                    key={g}
                    aria-pressed={group === g}
                    onClick={() => {
                      setGroup(group === g ? '' : String(g));
                      select('');
                    }}
                  >
                    {g || '全部分组'} {c}
                  </button>
                ))}
              </div>
              {manage.toolbar}
              <ArrowDownWideNarrow />
              <select
                aria-label="排序"
                value={sort}
                onChange={(e) => {
                  order(e.target.value as SortKey);
                  select('');
                }}
              >
                {Object.entries(sorts).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </nav>
          </div>
        )}
        {error && !firstRun && (
          <div role="alert" className="banner bad">
            {error}
            <button onClick={() => configure(true)}>检查设置</button>
          </div>
        )}
        {!firstRun && (
          <main ref={grid} tabIndex={-1} style={{ overflow: settings || detail ? 'hidden' : 'auto' }}>
            {list.map((n) => (
              <Card
                key={n.id}
                extra={manage.card(n)}
                node={n}
                active={current === n}
                query={query}
                preferred={config.preferredIpVersion}
                select={() => select(n.id)}
                run={run}
              />
            ))}
            {!list.length && (
              <section className="empty">
                <h3>{!snapshot ? '暂无本地快照' : '没有匹配的节点'}</h3>
                <button
                  onClick={() => {
                    if (!nodes.length) void refresh(true);
                    else {
                      reset();
                      hostCall(u?.setSubInputValue, '');
                    }
                  }}
                >
                  {nodes.length ? '清空筛选' : '刷新节点'}
                </button>
              </section>
            )}
          </main>
        )}
        {detail && current && (
          <Detail extra={manage.menu(current)} node={current} run={run} close={() => expand(false)} />
        )}
        {manage.content}
        {(settings || firstRun) && (
          <Settings
            inline={firstRun && !settings}
            advanced={() => configure(true)}
            back={guide ? () => showGuide(false) : undefined}
            key={token === undefined ? 'standard' : 'switch'}
            token={token}
            config={config}
            saved={saved}
            close={() => {
              configure(false);
              prefill(undefined);
            }}
            clear={() => {
              const result = bridge.clearCache();
              if (!result.ok) return result;
              ++refreshSeqRef.current;
              pending.current = false;
              loading(false);
              cache(null);
              reset();
              fail('');
              mark(false);
              return result;
            }}
          />
        )}
        {createPortal(
          <div className="floats">
            {toast && <output>{toast}</output>}
            {manage.floating}
          </div>,
          top ?? document.body,
        )}
        {manage.bottom}
        {!firstRun && !manage.sorting && (
          <aside>
            <div>
              {list.length} 个节点{' '}
              {hiddenCount > 0 && (
                <button className="hiddenCount" onClick={() => configure(true)}>
                  已隐藏 {hiddenCount} 台
                </button>
              )}
            </div>{' '}
            <span>↑ ↓ ← → 选择　 空格 详情　 ↵ {actions[config.defaultAction]}</span>
          </aside>
        )}
      </div>
    </TopDialog.Provider>
  );
}
