import { Apply, WebLinks, TokenInfo, TopDialog } from './Controls';
import { useContext, useState, useRef, useLayoutEffect, type ReactNode } from 'react';
import { X, Eye, EyeOff, ShieldCheck, Settings2 } from 'lucide-react';
import { getBridge, isMockBridge, validateProxyUrl } from './lib/mockBridge';
import { buildTokenApplyUrl } from './lib/format';
import type { PluginConfig, BridgeErrorCode, ClearCacheResult, TestConnectionResult } from './types/cfsm';

export const themes = { system: '跟随系统', light: '浅色', dark: '深色' };
export const actions = {
  'copy-ip': '复制 IP',
  'copy-ssh': '复制 SSH',
  'open-ssh': '终端直连',
  'open-panel': '打开面板',
  details: '查看详情',
  'copy-ddns': '复制 DDNS',
};
const hints: Record<BridgeErrorCode, string> = {
  CONFIG_MISSING: '请填写面板地址与只读 API Token',
  INVALID_URL: '请填写完整的 HTTP(S) 地址，去掉账号、查询参数与锚点',
  INVALID_CONFIG: '请检查配置格式',
  INVALID_PROXY: '代理地址无效，仅支持 http://、https://、socks5:// 或 socks5h://',
  AUTH_FAILED: 'Token 无效或权限不足（401/403），请重新签发 Token',
  FORBIDDEN_READONLY: '当前为只读令牌（scope: read），请升级为读写令牌（scope: full）',
  VALIDATION_ERROR: '提交参数校验未通过，请检查字段格式',
  CONFLICT: '资源状态冲突，请刷新后重试',
  NOT_FOUND: '目标资源不存在或已被删除',
  WAF_BLOCKED: 'WAF 拦截或返回网页，请检查面板地址及 /api/v1/* 的 User-Agent 规则',
  TIMEOUT: '连接超时，请检查面板地址、代理配置与网络连通性',
  CANCELLED: '已取消本次连接请求',
  NETWORK_ERROR: '网络连接失败，请检查 DNS、证书与代理',
  RATE_LIMITED: '请求过于频繁，请稍后重试或增加刷新冷却时间',
  HTTP_ERROR: '接口响应异常，请检查面板版本及 API 路径',
  STORAGE_ERROR: '本机文件读写失败，请检查目录权限',
  INVALID_SSH_TARGET: 'SSH 地址或别名无效，请检查资产配置',
  UNAVAILABLE: '当前环境暂不支持此操作',
};
export const hint = (code?: BridgeErrorCode | null) => hints[code ?? 'NETWORK_ERROR'];

const credentials = [
  'baseUrl',
  'apiToken',
  'customUserAgent',
  'proxyMode',
  'proxyUrl',
  'requestTimeoutSec',
] as const;

export function connectionError(r: Partial<TestConnectionResult>) {
  return [
    r.message || hint(r.errorCode),
    r.httpStatus && !r.message?.includes(`HTTP ${r.httpStatus}`) && `HTTP ${r.httpStatus}`,
    r.routeLabel && `走线：${r.routeLabel}`,
    r.errorCode === 'TIMEOUT' && '请检查网络代理设置',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function Modal({
  title,
  close,
  children,
  compact = false,
  drawer = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  compact?: boolean;
  drawer?: boolean;
}) {
  const top = useContext(TopDialog);
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    top((stack) => [...stack, dialog]);
    return () => {
      dialog.close?.();
      top((stack) => stack.filter((item) => item !== dialog));
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={drawer ? 'drawer' : compact ? 'compact' : ''}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="sheet">
        <header>
          <strong>{title}</strong>
          <button aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Settings({
  token,
  inline,
  advanced,
  back,
  config,
  close,
  saved,
  clear,
}: {
  token?: string;
  inline: boolean;
  advanced: () => void;
  back?: () => void;
  config: PluginConfig;
  close: () => void;
  saved: (c: PluginConfig) => void;
  clear: () => ClearCacheResult;
}) {
  const [draft, set] = useState(token ? { ...config, apiToken: token } : config);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (token !== undefined) input.current?.focus();
  }, [token]);
  const [visible, reveal] = useState(false);
  const [testing, test] = useState(false);
  const [error, fail] = useState('');
  const [info, report] = useState('');
  const bridge = getBridge();
  const network = useRef<HTMLDetailsElement>(null);
  const activeTest = useRef<symbol | null>(null);
  const [proxyStatus, setProxyStatus] = useState('正在检测系统代理…');
  const [highlight, setHighlight] = useState(false);
  useLayoutEffect(() => {
    if (highlight) network.current?.scrollIntoView?.({ block: 'start' });
  }, [highlight, inline]);
  useLayoutEffect(() => {
    let current = true;
    bridge.getSystemProxyInfo().then(
      (info) => {
        if (current)
          setProxyStatus(info.detected ? `系统代理：${info.proxyUrl}` : '未检测到系统代理，将直连');
      },
      () => {
        if (current) setProxyStatus('系统代理检测失败');
      },
    );
    return () => {
      current = false;
    };
  }, [bridge, inline]);
  useLayoutEffect(
    () => () => {
      if (activeTest.current) {
        activeTest.current = null;
        bridge.cancelTestConnection();
      }
    },
    [bridge],
  );
  const [testedCredentialKey, setTestedKey] = useState('');
  const applyUrl = buildTokenApplyUrl(draft.baseUrl);
  const currentCredentialKey = JSON.stringify(credentials.map((key) => draft[key]));
  const proxy = validateProxyUrl(draft.proxyUrl);
  const proxyError =
    draft.proxyMode !== 'custom' ? '' : !proxy.ok ? proxy.message : !proxy.value ? '请填写代理地址' : '';
  const seconds = draft.requestTimeoutSec;
  const timeoutError = !Number.isInteger(seconds) || seconds < 3 || seconds > 30;
  const requiresTest =
    !!token ||
    inline ||
    !config.baseUrl ||
    !config.apiToken ||
    credentials.some((key) => draft[key] !== config[key]);
  const locked = requiresTest && testedCredentialKey !== currentCredentialKey;
  const disabled = testing || !!proxyError || timeoutError || locked || !applyUrl || !draft.apiToken.trim();
  function patch(part: Partial<PluginConfig>) {
    if (credentials.some((key) => key in part)) {
      setTestedKey('');
      setHighlight(false);
    }
    set({ ...draft, ...part });
    fail('');
    report('');
  }
  function cancelTest() {
    activeTest.current = null;
    test(false);
    report('已取消连接测试');
    bridge.cancelTestConnection();
  }
  function revealNetwork() {
    setHighlight(true);
    if (network.current) network.current.open = true;
  }
  async function connect() {
    if (proxyError || timeoutError) return revealNetwork();
    if (!applyUrl) return fail('请先填写有效的 CFSM 面板地址');
    const id = Symbol();
    activeTest.current = id;
    setTestedKey('');
    setHighlight(false);
    test(true);
    fail('');
    report('');
    try {
      const r = await bridge.testConnection(draft);
      if (activeTest.current !== id) return;
      if (r.ok) {
        set({ ...draft, tokenMeta: r.tokenMeta ?? null, tokenScope: r.tokenMeta?.scope ?? 'unknown' });
        setTestedKey(currentCredentialKey);
        const route = r.routeLabel ? ` · 走线：${r.routeLabel}` : '';
        report(`连接成功 · ${r.latencyMs} ms · ${r.serverCount} 台节点 / ${r.onlineCount} 台在线${route}`);
      } else {
        if (
          r.httpStatus === 403 ||
          ['TIMEOUT', 'NETWORK_ERROR', 'INVALID_PROXY', 'WAF_BLOCKED'].includes(r.errorCode ?? '')
        )
          revealNetwork();
        fail(connectionError(r));
      }
    } catch {
      if (activeTest.current === id) {
        revealNetwork();
        fail(hint());
      }
    } finally {
      if (activeTest.current === id) {
        activeTest.current = null;
        test(false);
      }
    }
  }
  const form = (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled) return;
        const result = bridge.saveConfig(draft);
        if (result.ok) saved(result.config);
        else fail(result.message || hint(result.errorCode));
      }}
    >
      <div className="scroll">
        <p className="notice">
          <ShieldCheck />
          {isMockBridge()
            ? '演示环境仅模拟连接，请勿输入真实凭据'
            : 'API 凭据仅存于本机 0600 文件，不同步到云端'}
        </p>
        <fieldset disabled={testing}>
          <label>
            CFSM 面板地址
            <input
              required
              type="url"
              placeholder="https://panel.example.com"
              value={draft.baseUrl}
              onChange={(e) => patch({ baseUrl: e.target.value })}
            />
          </label>
          <div className="row">
            <label>
              API Token（只读或读写）
              <input
                ref={input}
                aria-label="只读 API Token"
                autoComplete="new-password"
                required
                type={visible ? 'text' : 'password'}
                value={draft.apiToken}
                onChange={(e) => patch({ apiToken: e.target.value })}
              />
            </label>
            <button
              type="button"
              aria-label={visible ? '隐藏 Token' : '显示 Token'}
              onClick={() => reveal(!visible)}
            >
              {visible ? <EyeOff /> : <Eye />}
            </button>
          </div>
          <div className="row wrap">
            <button
              type="button"
              className="applyToken"
              disabled={!applyUrl}
              onClick={() => {
                const result = bridge.openExternal(applyUrl);
                if (!result.ok) fail(result.message || hint(result.errorCode));
              }}
            >
              一键申请只读 Token ↗
            </button>
            <Apply base={draft.baseUrl} short />
            {!applyUrl && <small>请先填写有效的 CFSM 面板地址</small>}
          </div>
          <details ref={network} className={highlight ? 'network attention' : 'network'}>
            <summary>
              网络代理与高级设置
              <small title={proxyStatus}>
                {draft.proxyMode === 'system' ? proxyStatus : proxyStatus.replace('，将直连', '')}
              </small>
            </summary>
            {highlight && <p className="bad">请检查网络代理或填写站点放行的自定义 User-Agent 后重测。</p>}
            <div className="row">
              <label>
                网络代理
                <select
                  value={draft.proxyMode}
                  onChange={(e) => {
                    const proxyMode = e.target.value as PluginConfig['proxyMode'];
                    patch({ proxyMode, proxyUrl: proxy.ok ? draft.proxyUrl : '' });
                  }}
                >
                  <option value="system">跟随系统代理（默认）</option>
                  <option value="custom">自定义代理</option>
                  <option value="direct">直连</option>
                </select>
              </label>
              <label>
                请求超时（秒）
                <input
                  type="number"
                  required
                  min={3}
                  max={30}
                  value={seconds || ''}
                  onChange={(e) => {
                    const requestTimeoutSec = Number(e.target.value);
                    patch({ requestTimeoutSec, requestTimeoutMs: requestTimeoutSec * 1000 });
                  }}
                />
              </label>
            </div>
            {timeoutError && <p className="bad">请求超时须为 3–30 秒的整数</p>}
            {draft.proxyMode === 'custom' && (
              <label>
                代理地址
                <input
                  required
                  maxLength={512}
                  value={draft.proxyUrl}
                  placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                  onChange={(e) => patch({ proxyUrl: e.target.value })}
                />
              </label>
            )}
            {proxyError && <p className="bad">{proxyError}</p>}
            <label>
              User-Agent
              <input
                maxLength={160}
                value={draft.customUserAgent}
                onChange={(e) => patch({ customUserAgent: e.target.value })}
              />
            </label>
          </details>
          {!inline && (
            <>
              <div className="row">
                {(['defaultAction', 'theme'] as const).map((k) => (
                  <label key={k}>
                    {k === 'theme' ? '主题模式' : '默认回车动作'}
                    <select value={draft[k]} onChange={(e) => patch({ [k]: e.target.value })}>
                      {Object.entries(k === 'theme' ? themes : actions).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.autoHideAfterAction}
                  onChange={(e) => patch({ autoHideAfterAction: e.target.checked })}
                />
                操作后自动隐藏窗口
              </label>
              <details>
                <summary>Web 管理端 ↗</summary>
                <WebLinks base={draft.baseUrl} />
              </details>
              <details>
                <summary>安全与偏好设置</summary>
                <label>
                  高危删除撤回延迟（0–60 秒，默认 10 秒）
                  <input
                    type="number"
                    min="0"
                    max="60"
                    required
                    value={draft.dangerUndoDelaySec ?? 10}
                    onChange={(e) => patch({ dangerUndoDelaySec: Number(e.target.value) })}
                  />
                </label>
              </details>
              <details>
                <summary>高级设置</summary>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.showHiddenServers}
                    onChange={(e) => patch({ showHiddenServers: e.target.checked })}
                  />
                  显示隐藏节点
                </label>
                <div className="row">
                  {(['refreshCooldownSec', 'ddnsRefreshIntervalSec'] as const).map((key, i) => (
                    <label key={key}>
                      {i ? 'DDNS 同步间隔（秒）' : '刷新冷却（秒）'}
                      <input
                        type="number"
                        required
                        min={i ? 60 : 30}
                        max={i ? 86400 : 3600}
                        value={draft[key] || ''}
                        onChange={(e) => patch({ [key]: Number(e.target.value) })}
                      />
                    </label>
                  ))}
                </div>
                <button
                  className="bad"
                  type="button"
                  onClick={() => {
                    report('');
                    fail('');
                    const result = clear();
                    if (result.ok) report('已清除本地快照缓存');
                    else fail(result.message || hint(result.errorCode ?? 'STORAGE_ERROR'));
                  }}
                >
                  清除本地快照缓存
                </button>
              </details>
            </>
          )}
        </fieldset>
      </div>
      {error ? (
        <p className="bad" role="alert">
          {error}
        </p>
      ) : (
        info && (
          <p role="status">
            {info}
            {testedCredentialKey && (
              <>
                <br />
                <TokenInfo meta={draft.tokenMeta} />
              </>
            )}
          </p>
        )
      )}
      {locked && !error && !info && !testing && <p>请先点击「测试连接」，验证通过后再保存。</p>}
      <footer>
        {testing ? (
          <>
            <button type="button" onClick={cancelTest}>
              取消测试
            </button>
            <span>测试中（最多 {seconds}s）…</span>
          </>
        ) : (
          <button type="button" onClick={connect}>
            测试连接
          </button>
        )}
        {!inline && (
          <button type="button" onClick={close}>
            取消
          </button>
        )}
        {inline && back && (
          <button type="button" onClick={back}>
            返回节点
          </button>
        )}
        <button disabled={disabled} className="primary">
          {inline ? '保存并进入主页面' : '保存设置'}
        </button>
      </footer>
    </form>
  );
  if (inline) {
    return (
      <section className="welcome onboarding">
        <header>
          <h2>首次接入 CF-Server-Monitor 指引</h2>
          <button aria-label="设置" title="高级设置" onClick={advanced}>
            <Settings2 />
          </button>
        </header>
        <ol>
          <li>填写 CFSM 面板地址。</li>
          <li>按需申请只读或读写 Token，复制后粘贴到下方。</li>
          <li>点击「测试连接」，成功后选择「保存并进入主页面」。</li>
        </ol>
        {form}
      </section>
    );
  }
  return (
    <Modal title="插件设置" close={close}>
      {form}
    </Modal>
  );
}
