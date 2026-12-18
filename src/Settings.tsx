import { useState, useRef, useLayoutEffect, type ReactNode } from 'react';
import { X, Eye, EyeOff, ShieldCheck, Settings2 } from 'lucide-react';
import { getBridge, isMockBridge } from './lib/mockBridge';
import { buildTokenApplyUrl } from './lib/format';
import type { PluginConfig, BridgeErrorCode, TestConnectionResult } from './types/cfsm';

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
  AUTH_FAILED: 'Token 无效或权限不足（401/403），请重新签发只读 Token',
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

export function Modal({
  title,
  close,
  children,
  drawer = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  drawer?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={drawer ? 'drawer' : ''}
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
  inline,
  advanced,
  back,
  config,
  close,
  saved,
  clear,
  busy,
  toast,
}: {
  inline: boolean;
  advanced: () => void;
  back?: () => void;
  toast: string;
  config: PluginConfig;
  close: () => void;
  saved: (c: PluginConfig) => void;
  clear: () => boolean;
  busy: boolean;
}) {
  const [draft, set] = useState(config);
  const [visible, reveal] = useState(false);
  const [testing, test] = useState(false);
  const [error, fail] = useState('');
  const [info, report] = useState('');
  const uaSection = useRef<HTMLDetailsElement>(null);
  const [testedCredentialKey, setTestedKey] = useState('');
  const [testResult, setTestResult] = useState<TestConnectionResult>();
  const applyUrl = buildTokenApplyUrl(draft.baseUrl);
  const currentCredentialKey = [
    draft.baseUrl.trim().replace(/\/+$/, ''), draft.apiToken.trim(), draft.customUserAgent.trim(),
  ].join('\n');
  const credentials = ['baseUrl', 'apiToken', 'customUserAgent'] as const;
  const requiresTest = inline || !config.baseUrl || !config.apiToken ||
    credentials.some((key) => draft[key] !== config[key]);
  const locked = requiresTest && (testedCredentialKey !== currentCredentialKey || !testResult?.ok);
  const disabled = testing || busy || locked || !applyUrl || !draft.apiToken.trim();
  function patch(part: Partial<PluginConfig>) {
    if (credentials.some((key) => key in part)) {
      setTestedKey('');
      setTestResult(undefined);
    }
    set({ ...draft, ...part });
    fail('');
    report('');
  }
  async function connect() {
    if (!applyUrl) return fail('请先填写有效的 CFSM 面板地址');
    setTestResult(undefined);
    test(true);
    fail('');
    report('');
    try {
      const r = await getBridge().testConnection(draft);
      setTestResult(r);
      if (r.ok) {
        setTestedKey(currentCredentialKey);
        report(`连接成功 · ${r.latencyMs} ms · ${r.serverCount} 台节点 / ${r.onlineCount} 台在线`);
      } else if (r.errorCode === 'WAF_BLOCKED' || r.httpStatus === 403) {
        if (uaSection.current) uaSection.current.open = true;
        fail(hint(r.errorCode) + '。请填写站点放行的 User-Agent 后重测。');
      } else fail(hint(r.errorCode));
    } catch {
      fail(hint());
    } finally {
      test(false);
    }
  }
  const form = (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled) return;
        const result = getBridge().saveConfig(draft);
        if (result.ok) saved(result.config);
        else fail(hint(result.errorCode));
      }}
    >
      <div className="scroll">
        <p className="notice">
          <ShieldCheck />
          {isMockBridge()
            ? '演示环境仅模拟连接，请勿输入真实凭据'
            : '只读凭据仅存于本机 0600 文件，不同步到云端'}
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
              只读 API Token
              <input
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
          <div className="row">
            <button
              type="button"
              className="applyToken"
              disabled={!applyUrl}
              onClick={() => {
                const result = getBridge().openExternal(applyUrl);
                if (!result.ok) fail(hint(result.errorCode));
              }}
            >一键申请只读 Token ↗</button>
            {!applyUrl && <small>请先填写有效的 CFSM 面板地址</small>}
          </div>
          <details ref={uaSection}>
            <summary>高级：自定义 User-Agent</summary>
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
                  disabled={busy}
                  onClick={() => {
                    report('');
                    fail('');
                    if (clear()) report('已清除本地快照缓存');
                    else fail(hint('STORAGE_ERROR'));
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
        info && <p role="status">{info}</p>
      )}
      {locked && !error && <p>请先点击「测试连接」，验证通过后再保存。</p>}
      <footer>
        <button type="button" disabled={testing} onClick={connect}>
          {testing ? '测试中…' : '测试连接'}
        </button>
        {!inline && <button type="button" onClick={close}>取消</button>}
        {inline && back && <button type="button" onClick={back}>返回节点</button>}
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
          <button aria-label="设置" title="高级设置" onClick={advanced}><Settings2 /></button>
        </header>
        <ol>
          <li>填写 CFSM 面板地址。</li>
          <li>一键申请只读 Token，复制后粘贴到下方。</li>
          <li>点击「测试连接」，成功后选择「保存并进入主页面」。</li>
        </ol>
        {form}
      </section>
    );
  }
  return (
    <Modal title="插件设置" close={close}>
      {form}
      {toast && <output>{toast}</output>}
    </Modal>
  );
}
