import { useState, useRef, useEffect } from 'react';
import { Eye, Lock, ShieldCheck } from 'lucide-react';
import { getBridge } from './lib/mockBridge';
import { parseClipboardTokenCandidate } from './lib/validators';
import { buildAdminDeepLink } from './lib/format';
import type { PluginConfig, ServerCardItem as Node, RawCfsmServer } from './types/cfsm';
import { Modal } from './Settings';
import { TokenInfo, Apply, TaskButton, WebLinks, type Tools } from './Controls';
import { DangerConfirmModal, AddServerModal, InstallCommandModal } from './Commands';
import { QuickDdnsModal, sync } from './Ddns';
import { EditServerDrawer } from './Edit';

const actions = ['编辑', 'DDNS', '安装命令', '删除'] as const;
type Action = (typeof actions)[number];
type Panel =
  | { type: Action | '更多' | '查看完整配置'; node: Node }
  | { type: '新增' | '权限' | '全量 DDNS' | '排序' | 'Web 管理端' };
type Pending = { node: Node; end: number };
function Countdown({
  pending,
  cancel,
  execute,
}: {
  pending: Pending;
  cancel: () => void;
  execute: () => void;
}) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const remaining = pending.end - now;
    if (remaining <= 0) return;
    const timer = setTimeout(() => tick(Date.now()), remaining % 1000 || 1000);
    return () => clearTimeout(timer);
  }, [pending.end, now]);
  return (
    <div className="float">
      <span>
        将在 {Math.max(0, Math.ceil((pending.end - now) / 1000))} 秒后永久删除「{pending.node.name}
        」（尚未发起服务端请求）
      </span>
      <button className="primary" onClick={cancel}>
        撤回删除
      </button>
      <button onClick={execute}>立即执行</button>
    </div>
  );
}
export function useManagement({
  config,
  downgrade,
  all,
  filtered,
  reset,
  select,
  replace,
  notify,
  refresh,
  created,
  deleted,
}: {
  config: PluginConfig;
  downgrade: () => void;
  all: Node[];
  filtered: boolean;
  reset: () => void;
  select: (id: string) => void;
  replace: (token: string) => void;
  notify: Tools['notify'];
  refresh: () => void;
  created: (s: RawCfsmServer) => void;
  deleted: (id: string) => void;
}) {
  const bridge = getBridge();
  const generation = useRef(0);
  const [panel, open] = useState<Panel>();
  const [notice, warn] = useState('');
  const [candidate, offer] = useState('');
  const ignored = useRef(new Set<string>());
  const [sorting, sort] = useState<Node[]>();
  const [pending, queue] = useState<Pending>();
  const job = useRef<Pending | null>(null);
  const [deleting, mark] = useState('');
  const delay = config.dangerUndoDelaySec ?? 10;
  const base = config.baseUrl;
  const scope = config.tokenScope ?? config.tokenMeta?.scope;
  const read = scope === 'read';
  const timer = useRef<number>(undefined);
  function close() {
    open(undefined);
  }
  function deny(label: string) {
    clearTimeout(timer.current);
    warn(label);
    timer.current = window.setTimeout(() => warn(''), 4500);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  function clipboard() {
    if (!read || !config.apiToken) return;
    try {
      const c = parseClipboardTokenCandidate(bridge.readClipboardText(), config.apiToken);
      offer(c.valid && !ignored.current.has(c.token) ? c.token : '');
    } catch {
      offer('');
    }
  }
  useEffect(() => {
    if (!read) return;
    window.addEventListener('focus', clipboard);
    const visible = () => {
      if (!document.hidden) clipboard();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('focus', clipboard);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [read, config.apiToken]);
  const request: Tools['request'] = async (label, call, inspect) => {
    if (read && !inspect) {
      deny(label);
      return;
    }
    try {
      const start = generation.current;
      const r = await call();
      if (start !== generation.current) return;
      if (r.ok) return r.data;
      if (r.code === 'FORBIDDEN_READONLY') {
        downgrade();
        deny(label);
        if (!inspect && label !== '保存修改') close();
      } else notify(r.message);
    } catch {
      notify('请求失败，请检查网络连接');
    }
  };
  const tools: Tools = {
    request,
    notify,
    base,
    read,
    refresh,
    close,
    groups: [...new Set(all.map((n) => n.group))],
  };
  function undo() {
    job.current = null;
    queue(undefined);
  }
  async function execute(task: Pending) {
    if (job.current !== task) return;
    undo();
    const id = task.node.id;
    mark(id);
    const result = await request('删除', () => bridge.deleteServer(id, true));
    mark('');
    if (result) {
      sort(undefined);
      deleted(id);
      notify('已删除「' + task.node.name + '」');
    }
  }
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => execute(pending), Math.max(0, pending.end - Date.now()));
    return () => clearTimeout(timer);
  }, [pending, read]);
  function resetSession() {
    generation.current++;
    undo();
    close();
    sort(undefined);
    offer('');
    warn('');
  }
  function switchToken(token = '') {
    if (token) ignored.current.add(token);
    close();
    warn('');
    offer('');
    replace(token);
  }
  function start() {
    reset();
    close();
    sort([...all].sort((a, b) => a.sortOrder - b.sortOrder));
  }
  function move(n: Node, delta: number) {
    if (!sorting) return;
    const i = sorting.indexOf(n),
      j = i + delta;
    if (i < 0 || !sorting[j]) return;
    const next = sorting.slice();
    next.splice(i, 1);
    next.splice(j, 0, n);
    sort(next);
    select(n.id);
  }
  function action(node: Node, type: Action) {
    if (read) return deny(type);
    if (type === '删除' && (pending || deleting)) return notify('请先处理当前删除任务');
    open({ type, node });
  }
  function write(label: string, go: () => void) {
    return (
      <button
        key={label}
        title={read ? '需要完整读写权限' : label}
        className={read ? 'locked' : label === '删除' ? 'bad' : label === '+ 新增' ? 'applyToken' : ''}
        onClick={() => (read ? deny(label) : go())}
      >
        {read && <Lock size={12} aria-hidden="true" />}
        {label}
      </button>
    );
  }
  function menu(node: Node) {
    return (
      <div className="tabs wrap">
        {actions.map((k) => write(k, () => action(node, k)))}
        {read && <button onClick={() => open({ type: '查看完整配置', node })}>查看完整配置</button>}
        <button
          onClick={() => bridge.openExternal(buildAdminDeepLink(base, 'editServer', { serverId: node.id }))}
        >
          在 Web 端编辑 ↗
        </button>
      </div>
    );
  }
  function card(n: Node) {
    if (sorting)
      return (
        <>
          <button disabled={sorting[0] === n} onClick={() => move(n, -1)}>
            ↑
          </button>
          <button disabled={sorting.at(-1) === n} onClick={() => move(n, 1)}>
            ↓
          </button>
        </>
      );
    return (
      <>
        {(pending?.node.id === n.id || deleting === n.id) && <small className="bad">待删除</small>}
        <button aria-label={'更多操作 · ' + n.name} onClick={() => open({ type: '更多', node: n })}>
          ⋯
        </button>
      </>
    );
  }
  const toolbar = (
    <>
      {write('+ 新增', () => open({ type: '新增' }))}
      {write('排序', () => (filtered ? open({ type: '排序' }) : start()))}
      {write('全量 DDNS', () => open({ type: '全量 DDNS' }))}
      <button onClick={() => open({ type: 'Web 管理端' })}>Web 管理端 ↗</button>
    </>
  );
  const badge = (
    <button className={'badge ' + (scope === 'full' ? 'good' : '')} onClick={() => open({ type: '权限' })}>
      {scope === 'full' ? <ShieldCheck /> : <Eye />}
      {read ? '只读' : scope === 'full' ? '读写' : '待识别'}
    </button>
  );
  const floating = (
    <>
      {read && candidate && (
        <div className="float">
          <span>检测到剪贴板中有新的 CFSM 令牌，是否前往设置测试并切换？</span>
          <button className="primary" onClick={() => switchToken(candidate)}>
            填入并测试
          </button>
          <button
            onClick={() => {
              ignored.current.add(candidate);
              offer('');
            }}
          >
            忽略
          </button>
        </div>
      )}
      {notice && (
        <div className="float" role="alert">
          <span>🔒 「{notice}」需要完整读写权限 (scope: full) · 当前为只读令牌</span>
          <Apply base={base} />
          <button onClick={() => switchToken()}>更换 Token</button>
          <button aria-label="关闭提示" onClick={() => warn('')}>
            ×
          </button>
        </div>
      )}
      {pending && <Countdown pending={pending} cancel={undo} execute={() => execute(pending)} />}
    </>
  );
  const baseline = sorting ? [...all].sort((a, b) => a.sortOrder - b.sortOrder) : [];
  const changed = sorting?.some((n, i) => baseline[i]?.id !== n.id);
  const bottom = sorting && (
    <aside>
      <span>{changed ? '排序已变更' : '包含隐藏节点'} · Alt + ↑ / ↓ 调整顺序</span>
      <div>
        <button onClick={() => sort(undefined)}>取消</button>
        <TaskButton
          disabled={!changed}
          run={async () => {
            const ids = sorting.map((n) => n.id);
            if (ids.length !== all.length || all.some((n) => !ids.includes(n.id)))
              return notify('节点已变化，请重新排序');
            if (await request('保存排序', () => bridge.reorderServers(ids))) {
              sort(undefined);
              refresh();
              notify('排序已保存');
            }
          }}
        >
          保存排序
        </TaskButton>
      </div>
    </aside>
  );
  function content() {
    if (!panel) return null;
    switch (panel.type) {
      case '权限':
        return (
          <Modal compact title="令牌权限" close={close}>
            <div className="scroll stack">
              <TokenInfo meta={config.tokenMeta} scope={scope} />
              {read && (
                <>
                  <Apply base={base} />
                  <button onClick={() => switchToken()}>更换为读写 Token</button>
                </>
              )}
            </div>
          </Modal>
        );
      case 'Web 管理端':
        return (
          <Modal compact title="Web 管理端" close={close}>
            <div className="scroll stack">
              <WebLinks base={base} />
            </div>
          </Modal>
        );
      case '排序':
        return (
          <Modal title="节点排序" close={close}>
            <div className="scroll stack">
              排序需要显示所有节点，包括隐藏节点。
              <button className="primary" onClick={start}>
                清空筛选并开始排序
              </button>
            </div>
          </Modal>
        );
      case '全量 DDNS':
        return (
          <Modal title="全量 DDNS 同步" close={close}>
            <div className="scroll stack">
              <div className="warning">
                将强制同步所有已启用 DDNS 的节点（当前快照共 {all.filter((n) => n.ddns?.enabled).length}{' '}
                台），可能覆盖现有 DNS 记录。
              </div>
            </div>
            <footer>
              <button onClick={close}>取消</button>
              <TaskButton run={() => sync(tools)}>确认同步</TaskButton>
            </footer>
          </Modal>
        );
      case '新增':
        return <AddServerModal {...tools} created={created} />;
      case '更多':
        return (
          <Modal title={panel.node.name} close={close}>
            {menu(panel.node)}
          </Modal>
        );
      case '查看完整配置':
      case '编辑':
        return <EditServerDrawer {...tools} node={panel.node} />;
      case '安装命令':
        return <InstallCommandModal tools={tools} id={panel.node.id} name={panel.node.name} />;
      case 'DDNS':
        return <QuickDdnsModal {...tools} node={panel.node} />;
      case '删除':
        return (
          <DangerConfirmModal
            {...tools}
            node={panel.node}
            delay={delay}
            confirm={() => {
              if (read) return deny('删除');
              close();
              const task = { node: panel.node, end: Date.now() + delay * 1000 };
              job.current = task;
              if (delay) queue(task);
              else void execute(task);
            }}
          />
        );
    }
  }
  return {
    waiting: !!pending,
    content: content(),
    badge,
    toolbar,
    floating,
    bottom,
    sorting,
    move,
    menu,
    card,
    action,
    clipboard,
    resetSession,
    close,
    cancel: () => sort(undefined),
  };
}
