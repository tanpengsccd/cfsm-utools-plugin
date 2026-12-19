import { useState, useEffect, useRef } from 'react';
import type {
  AgentCommandResult,
  AgentTargetOs,
  AutoDiscoveryCommandOptions,
  RawCfsmServer,
} from './types/cfsm';
import { getBridge } from './lib/mockBridge';
import { buildAdminDeepLink } from './lib/format';
import { validateServerCreate } from './lib/validators';
import { Modal } from './Settings';
import { Check, Groups, Choices, TaskButton, type Tools, type Target } from './Controls';

function System({
  value,
  set,
  uninstall = false,
}: {
  value: AgentTargetOs;
  set: (os: AgentTargetOs) => void;
  uninstall?: boolean;
}) {
  return (
    <label>
      目标系统
      <select value={value} onChange={(e) => set(e.target.value as AgentTargetOs)}>
        <option value="linux">Linux</option>
        <option value="mac">macOS</option>
        <option value="windows">Windows</option>
        {!uninstall && <option value="docker">Docker</option>}
      </select>
    </label>
  );
}
function Command({ result, tools }: { result: AgentCommandResult; tools: Tools }) {
  return (
    <>
      {result.autoDiscoveryEnabled === false && (
        <div className="warning">
          自动发现未启用{' '}
          <button onClick={() => getBridge().openExternal(buildAdminDeepLink(tools.base, 'security'))}>
            去 Web 端开启 ↗
          </button>
        </div>
      )}
      {result.warnings?.join(' · ')}
      {result.command && (
        <>
          <pre>{result.command}</pre>
          <button
            className="applyToken"
            onClick={() => tools.notify(getBridge().copyText(result.command) ? '命令已复制' : '复制失败')}
          >
            复制命令
          </button>
        </>
      )}
    </>
  );
}
const defaults: AutoDiscoveryCommandOptions = {
  target_os: 'linux',
  install_mode: 'current-user',
  auto_update: true,
};
export function InstallCommandModal({
  tools,
  id,
  name,
  initial,
  options = defaults,
}: {
  tools: Tools;
  id: string;
  name: string;
  initial?: AgentCommandResult | null;
  options?: AutoDiscoveryCommandOptions;
}) {
  const [os, set] = useState(options.target_os);
  const [command, show] = useState(initial);
  const [loading, load] = useState(!initial);
  async function fetchCommand(target_os: AgentTargetOs) {
    set(target_os);
    show(null);
    load(true);
    show(
      await tools.request('安装命令', () =>
        getBridge().getAgentCommand(id, { ...options, mode: 'install', target_os }),
      ),
    );
    load(false);
  }
  useEffect(() => {
    let live = true;
    if (!initial && id)
      queueMicrotask(() => {
        if (live) void fetchCommand(os);
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <Modal title={command ? '探针安装命令就绪' : '探针安装命令'} close={tools.close}>
      <div className="scroll stack">
        <strong>
          {name} · {id}
        </strong>
        <fieldset disabled={loading}>
          <System value={os} set={fetchCommand} />
        </fieldset>
        {command ? (
          <Command result={command} tools={tools} />
        ) : loading ? (
          '正在生成命令…'
        ) : (
          <button onClick={() => fetchCommand(os)}>重新获取</button>
        )}
      </div>
      <footer>
        <button className="primary" onClick={tools.close}>
          完成
        </button>
      </footer>
    </Modal>
  );
}
export function AddServerModal(t: Tools & { created: (s: RawCfsmServer) => void }) {
  const [auto, tab] = useState(false);
  const [draft, set] = useState({ name: '', server_group: '', region: '', tags: '', note: '' });
  const [custom, rename] = useState('');
  const [options, update] = useState(defaults);
  const [result, show] = useState<AgentCommandResult>();
  const [added, done] = useState<{ server: RawCfsmServer; installCommand?: AgentCommandResult | null }>();
  const [busy, lock] = useState(false);
  if (added)
    return (
      <InstallCommandModal
        tools={t}
        name={String(added.server.name || draft.name)}
        id={String(added.server.id ?? '')}
        initial={added.installCommand}
        options={options}
      />
    );
  const valid = validateServerCreate({
    ...(auto ? { name: custom || 'Auto' } : draft),
    include_install_command: true,
    install_options: options,
  });
  async function submit() {
    if (!valid.value) return;
    lock(true);
    if (auto)
      show(
        await t.request('自动发现脚本', () =>
          getBridge().getAutoDiscoveryCommand({ ...options, name: custom || undefined }),
        ),
      );
    else {
      const data = await t.request('新增节点', () => getBridge().createServer(valid.value!));
      if (data) {
        t.created(data.server);
        done(data);
      }
    }
    lock(false);
  }
  const settings = (
    <div className="fields">
      <System value={options.target_os} set={(target_os) => update({ ...options, target_os })} />
      <label>
        安装方式
        <select
          value={options.install_mode}
          onChange={(e) =>
            update({ ...options, install_mode: e.target.value as typeof options.install_mode })
          }
        >
          <Choices items={['current-user', 'cfsm-user']} />
        </select>
      </label>
      <label>
        GH 代理
        <input
          value={options.gh_proxy ?? ''}
          onChange={(e) => update({ ...options, gh_proxy: e.target.value })}
        />
      </label>
      <Check
        label="自动更新"
        on={!!options.auto_update}
        set={(auto_update) => update({ ...options, auto_update })}
      />
    </div>
  );
  return (
    <Modal title="新增节点" close={t.close}>
      <div className="tabs">
        {['手动新增', '自动发现脚本'].map((v, i) => (
          <button key={v} disabled={busy} aria-pressed={auto === !!i} onClick={() => tab(!!i)}>
            {v}
          </button>
        ))}
      </div>
      <div className="scroll stack">
        <fieldset disabled={busy} onChange={() => show(undefined)}>
          {auto ? (
            <>
              <label>
                自定义名称
                <input value={custom} onChange={(e) => rename(e.target.value)} />
              </label>
              {settings}
            </>
          ) : (
            <>
              <Groups items={t.groups} />
              <div className="fields">
                {(['name', 'server_group', 'region', 'tags'] as const).map((key, i) => (
                  <label key={key}>
                    {['节点名称', '分组', '地区代码', '标签（逗号分隔）'][i]}
                    <input
                      required={!i}
                      list={i === 1 ? 'groups' : undefined}
                      value={draft[key]}
                      onChange={(e) => set({ ...draft, [key]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              <label>
                备注
                <textarea
                  maxLength={500}
                  value={draft.note}
                  onChange={(e) => set({ ...draft, note: e.target.value })}
                />
              </label>
              <details>
                <summary>探针安装命令选项</summary>
                {settings}
              </details>
            </>
          )}
        </fieldset>
        {auto && result && <Command tools={t} result={result} />}
      </div>
      <footer>
        <span className="bad">{valid.firstError}</span>
        <TaskButton disabled={!valid.ok} run={submit}>
          {auto ? '生成脚本' : '创建节点'}
        </TaskButton>
      </footer>
    </Modal>
  );
}
export function DangerConfirmModal(t: Target & { delay: number; confirm: () => void }) {
  const current = useRef<AgentTargetOs>('linux');
  const [phrase, type] = useState('');
  const [os, set] = useState<AgentTargetOs>('linux');
  const [result, show] = useState<AgentCommandResult>();
  const { id, name } = t.node;
  return (
    <Modal title="删除节点" close={t.close}>
      <div className="scroll stack">
        <div className="risk">
          将永久删除「{name}」（ID {id}）及其历史指标、CMDB 资产与 DDNS 配置，执行后不可恢复。
          <br />
          {t.delay ? '确认后有 ' + t.delay + ' 秒可撤回。' : '确认后将立即永久删除，无法撤回'}
        </div>
        <strong>复制探针卸载命令</strong>
        <div className="row">
          <System
            value={os}
            uninstall
            set={(v) => {
              current.current = v;
              set(v);
              show(undefined);
            }}
          />
          <TaskButton
            className="applyToken"
            key={os}
            run={async () => {
              const res = await t.request('卸载命令', () =>
                getBridge().getAgentCommand(id, { mode: 'uninstall', target_os: os }),
              );
              if (res && os === current.current) show(res);
            }}
          >
            获取卸载命令
          </TaskButton>
        </div>
        {result && <Command result={result} tools={t} />}
        <label>
          输入节点名称「{name}」以确认删除（完全匹配）
          <input autoComplete="off" value={phrase} onChange={(e) => type(e.target.value)} />
        </label>
      </div>
      <footer>
        <button onClick={t.close}>取消</button>
        <button className="danger" disabled={!phrase || phrase !== name} onClick={t.confirm}>
          确认删除
        </button>
      </footer>
    </Modal>
  );
}
