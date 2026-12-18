import { ErrorBoundary } from '../src/ErrorBoundary';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../src/App';
import { buildMockSnapshot, createMockBridge, getBridge } from '../src/lib/mockBridge';
import type { ExtendedUToolsApi } from '../src/types/bridge';

afterEach(() => {
  cleanup();
  delete window.cfsmBridge;
  delete window.__cfsmPreloadError;
  Reflect.deleteProperty(window, 'utools');
  localStorage.clear();
  vi.useRealTimers();
});
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const key = (key: string, ctrlKey = false) => fireEvent.keyDown(window, { key, ctrlKey });
const cards = () => screen.getAllByRole('article');
function host() {
  const bridge = (window.cfsmBridge = createMockBridge());
  const api = {
    onPluginEnter: vi.fn(),
    onMainPush: vi.fn(),
    onPluginOut: vi.fn(),
    setSubInput: vi.fn(),
    setSubInputValue: vi.fn(),
    hideMainWindow: vi.fn(),
  };
  window.utools = api as unknown as ExtendedUToolsApi;
  return {
    bridge,
    api,
    enter: (payload = 'SM', code = 'cfsm-search') =>
      act(() => {
        api.onPluginEnter.mock.calls[0][0]({ payload, code, type: 'regex' });
      }),
  };
}

it('renders cached visible nodes and fleet counts synchronously', () => {
  const fetch = vi.spyOn(getBridge(), 'fetchSnapshot');
  render(<App />);
  expect(cards()).toHaveLength(7);
  for (const name of ['全部 7', '在线 6', '离线 1', '即将到期 3', '高流量 2', 'DDNS漂移 1'])
    expect(screen.getByRole('button', { name })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
});

it('combines keywords, initials, status and group filters', () => {
  render(<App />);
  const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  search('香港');
  expect(cards()[0].querySelector('mark')).toHaveTextContent('香港');
  search('xg cn2');
  expect(cards()).toHaveLength(1);
  expect(cards()[0]).toHaveTextContent('192.0.2.11');
  search('');
  click('欧美存储 2');
  expect(cards()).toHaveLength(2);
  click('离线 1');
  expect(cards()).toHaveLength(1);
  expect(cards()[0]).toHaveTextContent('法兰克福');
});

it('navigates, copies and dismisses only the uppermost dialog', () => {
  const copy = vi.spyOn(getBridge(), 'copyText');
  render(<App />);
  key('ArrowRight');
  key('ArrowDown');
  key('ArrowLeft');
  key('ArrowUp');
  key('ArrowRight');
  expect(cards()[1]).toHaveAttribute('aria-current', 'true');
  key('Enter');
  expect(copy).toHaveBeenCalledWith(cards()[1].querySelector('.address')?.textContent);
  key(' ');
  expect(within(screen.getByRole('dialog')).getByText('IPv6')).toBeVisible();
  key(',', true);
  expect(screen.getAllByRole('dialog')).toHaveLength(2);
  fireEvent.keyDown(screen.getByLabelText('只读 API Token'), { key: 's', ctrlKey: true });
  expect(copy).toHaveBeenCalledTimes(1);
  key('Escape');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  key('Escape');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('tests draft credentials, explains WAF and persists theme and default action', async () => {
  const { bridge } = host();
  const test = vi.spyOn(bridge, 'testConnection');
  render(<App />);
  click('设置');
  click('测试连接');
  expect(await screen.findByText(/36 ms · 8 台节点 \/ 7 台在线/)).toBeVisible();
  test.mockResolvedValueOnce({
    ok: false,
    errorCode: 'WAF_BLOCKED',
    message: '',
    serverCount: 0,
    onlineCount: 0,
    latencyMs: 2,
  });
  click('测试连接');
  expect(await screen.findByRole('alert')).toHaveTextContent('WAF');
  fireEvent.change(screen.getByLabelText('主题模式'), { target: { value: 'dark' } });
  fireEvent.change(screen.getByLabelText('默认回车动作'), { target: { value: 'details' } });
  await act(async () => { click('保存设置'); });
  expect(bridge.loadConfig()).toMatchObject({ theme: 'dark', defaultAction: 'details' });
  expect(document.querySelector('.app')).toHaveAttribute('data-theme', 'dark');
  expect(document.documentElement.style.colorScheme).toBe('dark');
  key('Enter');
  expect(screen.getByRole('dialog')).toBeVisible();
  key('Escape');
  click('切换主题');
  expect(bridge.loadConfig().theme).toBe('system');
});

it('keeps cards on failed force refresh and allows retry', async () => {
  const { bridge } = host();
  const fetch = vi.spyOn(bridge, 'fetchSnapshot').mockResolvedValueOnce({
    ok: false,
    notModified: false,
    snapshot: null,
    latencyMs: 1,
    warnings: [],
    errorCode: 'AUTH_FAILED',
  });
  render(<App />);
  click('强制刷新');
  expect(await screen.findByRole('alert')).toHaveTextContent('401/403');
  expect(fetch).toHaveBeenCalledWith({ force: true });
  expect(cards()).toHaveLength(7);
  await act(async () => {
    key('r', true);
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('resolves preload main push selection, honors cooldown and auto hide', () => {
  const { bridge, api, enter } = host();
  bridge.saveConfig({ autoHideAfterAction: true });
  const fetch = vi.spyOn(bridge, 'fetchSnapshot');
  render(<App />);
  expect(api.onMainPush).not.toHaveBeenCalled();
  bridge.consumePendingSelection = () => ({
    serverId: String(buildMockSnapshot().rawServers[0].id), query: 'xg cn2', ts: Date.now(),
  });
  enter('SM xg cn2');
  expect(screen.getByRole('dialog')).toHaveAccessibleName(/香港/);
  expect(api.setSubInputValue).toHaveBeenCalledWith('xg cn2');
  expect(fetch).not.toHaveBeenCalled();
  key('Escape');
  key('Enter');
  expect(api.hideMainWindow).toHaveBeenCalled();
});

it('preserves subinput and selection on silent 304 and stops timers on exit', async () => {
  vi.useFakeTimers();
  const { bridge, api, enter } = host();
  vi.spyOn(bridge, 'loadSnapshot').mockReturnValue(buildMockSnapshot(Date.now() - 31000));
  const fetch = vi.spyOn(bridge, 'fetchSnapshot').mockResolvedValue({
    ok: true,
    snapshot: buildMockSnapshot(),
    latencyMs: 12,
    notModified: true,
    warnings: [],
  });
  render(<App />);
  enter('VPS');
  act(() => {
    api.setSubInput.mock.calls[0][0]({ text: '亚太主力' });
  });
  key('ArrowRight');
  const chosen = cards()[1].getAttribute('aria-label')!;
  await act(async () => {});
  expect(fetch).toHaveBeenCalledWith({ force: false });
  expect(cards()).toHaveLength(3);
  expect(screen.getByRole('article', { name: chosen })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByText('304 未变更')).toBeVisible();
  act(() => api.onPluginOut.mock.calls[0][0]());
  act(() => {
    vi.advanceTimersByTime(180000);
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shows onboarding with no credentials and handles settings entry', async () => {
  const { bridge, enter } = host();
  bridge.saveConfig({ apiToken: '' });
  const fetch = vi.spyOn(bridge, 'fetchSnapshot');
  render(<App />);
  enter();
  expect(screen.getByText(/0600/)).toBeVisible();
  enter('SM设置', 'cfsm-settings');
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  await screen.findByText(/未检测到系统代理/);
});

it('keeps list actions out of modal content and moves the toast into the top dialog', async () => {
  const copy = vi.spyOn(getBridge(), 'copyText');
  render(<App />);
  key('Enter');
  key(' ');
  const drawer = screen.getByRole('dialog');
  expect(drawer.querySelector('output')).toHaveTextContent('已复制');
  const body = within(drawer).getByText('运行时长');
  for (const key of ['Enter', 'ArrowRight', ' ']) fireEvent.keyDown(body, { key });
  expect(copy).toHaveBeenCalledTimes(1);
  expect(drawer).toBeVisible();
  expect(cards()[0]).toHaveAttribute('aria-current', 'true');
  key(',', true);
  const settings = screen.getByRole('dialog', { name: '插件设置' });
  expect(settings.querySelector('output')).toHaveTextContent('已复制');
  expect(drawer.querySelector('output')).toBeNull();
  await screen.findByText(/未检测到系统代理/);
});

it('marks initials and explains region, note, network and asset matches', () => {
  render(<App />);
  const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
  const card = (name: RegExp) => screen.getByRole('article', { name });
  search('xg');
  expect(card(/香港/).querySelector('strong mark')).toHaveTextContent('香港');
  expect(card(/东京/).querySelector('.source')).toHaveTextContent('命中备注');
  expect(card(/东京/).querySelector('.source mark')).toHaveTextContent('需关');
  search('dj');
  expect(card(/东京/).querySelector('strong mark')).toHaveTextContent('东京');
  for (const [term, field] of [
    ['HK', '地区'],
    ['192.0.2.11', 'IP'],
    ['ExampleCloud', '厂商'],
    ['日常办公', '用途'],
  ]) {
    search(term);
    expect(card(/香港/).querySelector('.source')).toHaveTextContent('命中' + field);
    expect(card(/香港/).querySelector('.source mark')).toHaveTextContent(term);
  }
});

it('reveals hidden nodes through advanced settings', async () => {
  const { bridge, api } = host();
  render(<App />);
  expect(api.onMainPush).not.toHaveBeenCalled();
  click('已隐藏 1 台');
  fireEvent.click(screen.getByText('高级设置'));
  fireEvent.click(screen.getByLabelText('显示隐藏节点'));
  await act(async () => { click('保存设置'); });
  expect(bridge.loadConfig().showHiddenServers).toBe(true);
  expect(cards()).toHaveLength(8);
  expect(screen.queryByText('已隐藏 1 台')).toBeNull();
  expect(screen.getByRole('article', { name: /台北/ })).toBeVisible();
});

it('hides inactive filters in guide and supports clear and first down arrow', () => {
  render(<App />);
  click('引导');
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('navigation')).toBeNull();
  key('Escape');
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'no-matching-node' } });
  expect(screen.getByText('没有匹配的节点')).toBeVisible();
  click('清空搜索');
  expect(search).toHaveFocus();
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(screen.getByRole('main')).toHaveFocus();
  expect(cards()[0]).toHaveAttribute('aria-current', 'true');
});

it('localizes DDNS, billing, overage actions and timestamps in details', () => {
  render(<App />);
  click('DDNS漂移 1');
  key(' ');
  const drawer = screen.getByRole('dialog');
  expect(drawer).toHaveTextContent('启用 · IP 已漂移');
  expect(drawer).not.toHaveTextContent('· ok');
  expect(drawer).toHaveTextContent('IPv4+IPv6');
  expect(drawer).toHaveTextContent('双向总计');
  expect(drawer).toHaveTextContent('仅告警');
  for (const label of ['上次同步', '最后上报'])
    expect(within(drawer).getByText(label).nextElementSibling).toHaveTextContent(
      /^\d{4}\/\d{1,2}\/\d{1,2} \d{2}:\d{2}:\d{2}$/,
    );
});

it.each(['baseUrl', 'apiToken'])('guides first entry without %s and keeps inline setup on pick', async (field) => {
  const { bridge, api, enter } = host();
  vi.spyOn(bridge, 'loadConfig').mockReturnValue({ ...bridge.loadConfig(), [field]: '' });
  const fetch = vi.spyOn(bridge, 'fetchSnapshot');
  Object.assign(api, { isDarkColors: true, removeSubInput: false });
  render(<App />);
  enter('CFSM');
  expect(screen.getByRole('heading', { name: /首次接入/ })).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.queryByRole('article')).toBeNull();
  expect(screen.queryByText('演示数据')).toBeNull();
  expect(screen.getByLabelText('CFSM 面板地址')).toBeVisible();
  expect(screen.getByLabelText('只读 API Token')).toBeVisible();
  expect(screen.getByRole('button', { name: '测试连接' })).toBeVisible();
  expect(screen.getByRole('button', { name: '保存并进入主页面' })).toBeVisible();
  click('设置');
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(screen.getByLabelText('CFSM 面板地址')).toBeVisible();
  click('取消');
  bridge.consumePendingSelection = () => ({ action: 'open-settings', query: '日本', ts: Date.now() });
  enter('sm 日本');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByLabelText('只读 API Token')).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  await screen.findByText(/未检测到系统代理/);
});

it('opens search and loads cards from a missing snapshot', async () => {
  const { bridge, enter } = host();
  vi.spyOn(bridge, 'loadSnapshot').mockReturnValue(null);
  render(<App />);
  bridge.consumePendingSelection = () => ({ action: 'open-search', query: 'hk', ts: Date.now() });
  enter('vps hk');
  expect(await screen.findByRole('article', { name: /香港/ })).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows a copyable error when startup fails', () => {
  const { bridge } = host();
  vi.spyOn(bridge, 'loadConfig').mockImplementation(() => { throw new Error('startup failure'); });
  const copy = vi.spyOn(bridge, 'copyText').mockReturnValue(true);
  render(<ErrorBoundary><App /></ErrorBoundary>, { onCaughtError: () => {} });
  expect(screen.getByRole('alert')).toHaveTextContent('CFSM 界面加载失败');
  click('复制错误信息');
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('startup failure'));
});


it('never falls back to an existing browser demo when preload is missing', () => {
  getBridge();
  window.utools = { getAppVersion: () => '7.8.0' } as ExtendedUToolsApi;
  window.__cfsmPreloadError = 'module initialization failed';
  expect(getBridge).toThrow('Preload 桥接未加载');
  render(<App />);
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('Preload 桥接未加载');
  expect(alert).toHaveTextContent('module initialization failed');
  expect(alert).toHaveTextContent('7.8.0');
  expect(screen.queryByRole('article')).toBeNull();
  expect(screen.queryByText('演示数据')).toBeNull();
});

it('diagnoses missing preload even if it never ran', () => {
  window.utools = {} as ExtendedUToolsApi;
  render(<App />);
  expect(screen.getByRole('alert')).toHaveTextContent('未收到 preload.js');
  expect(screen.queryByRole('article')).toBeNull();
});

it('saves first-run credentials inline and starts the first sync', async () => {
  const { bridge, enter } = host();
  bridge.saveConfig({ baseUrl: '', apiToken: '' });
  const fetch = vi.spyOn(bridge, 'fetchSnapshot').mockResolvedValue({
    ok: true, snapshot: buildMockSnapshot(), notModified: false, latencyMs: 0, warnings: [],
  });
  render(<App />);
  enter('VPS');
  const open = vi.spyOn(bridge, 'openExternal').mockReturnValue({ ok: true, url: '' });
  const apply = screen.getByRole('button', { name: '一键申请只读 Token ↗' });
  let save = screen.getByRole('button', { name: '保存并进入主页面' });
  expect(apply).toBeDisabled();
  expect(save).toBeDisabled();
  const address = screen.getByLabelText('CFSM 面板地址');
  fireEvent.change(address, { target: { value: 'ftp://example.com' } });
  expect(apply).toBeDisabled();
  fireEvent.change(address, { target: { value: 'https://panel.example.com/' } });
  fireEvent.click(apply);
  expect(open).toHaveBeenCalledWith('https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM');
  fireEvent.change(screen.getByLabelText('只读 API Token'), { target: { value: 'demo' } });
  click('设置');
  click('取消');
  expect(screen.getByLabelText('只读 API Token')).toHaveValue('demo');
  expect(save).toBeDisabled();
  save = screen.getByRole('button', { name: '保存并进入主页面' });
  fireEvent.submit(save.closest('form')!);
  expect(fetch).not.toHaveBeenCalled();
  for (const [label, value] of [['CFSM 面板地址', 'https://panel.example.com'], ['只读 API Token', 'updated'], ['User-Agent', 'test-agent']]) {
    await act(async () => { click('测试连接'); });
    expect(save).toBeEnabled();
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(save).toBeDisabled();
  }
  await act(async () => { click('测试连接'); });
  await act(async () => { click('保存并进入主页面'); });
  expect(cards()).toHaveLength(7);
  expect(bridge.loadConfig().baseUrl).toBe('https://panel.example.com');
  expect(fetch).toHaveBeenCalledWith({ force: true });
  expect(screen.queryByText(/首次接入/)).toBeNull();
});

it('allows preference changes but gates changed credentials in settings', async () => {
  const { bridge } = host();
  const open = vi.spyOn(bridge, 'openExternal').mockReturnValue({ ok: true, url: '' });
  vi.spyOn(bridge, 'testConnection').mockResolvedValueOnce({
    ok: false, httpStatus: 403, errorCode: 'AUTH_FAILED', latencyMs: 1, serverCount: 0, onlineCount: 0, message: '',
  });
  render(<App />);
  click('设置');
  const save = screen.getByRole('button', { name: '保存设置' });
  fireEvent.change(screen.getByLabelText('主题模式'), { target: { value: 'dark' } });
  expect(save).toBeEnabled();
  click('一键申请只读 Token ↗');
  expect(open).toHaveBeenCalledWith('https://panel.example.com/admin?tab=api_tokens&action=create_token&scope=read&name=uTools%20CFSM');
  fireEvent.change(screen.getByLabelText('只读 API Token'), { target: { value: 'updated' } });
  expect(save).toBeDisabled();
  await act(async () => { click('测试连接'); });
  expect(screen.getByLabelText('User-Agent').closest('details')).toHaveAttribute('open');
  expect(save).toBeDisabled();
  await act(async () => { click('测试连接'); });
  expect(save).toBeEnabled();
  fireEvent.change(screen.getByLabelText('User-Agent'), { target: { value: 'changed' } });
  expect(save).toBeDisabled();
});

it('opens a choice made before React mounted even if enter was already dispatched', () => {
  const { bridge } = host();
  const snapshot = buildMockSnapshot();
  bridge.consumePendingSelection = () => ({
    serverId: String(snapshot.rawServers[1].id), action: 'select-server', query: '日本', ts: Date.now(),
  });
  const save = bridge.saveSearchCache = vi.fn();
  render(<App />);
  expect(screen.getByRole('dialog')).toHaveAccessibleName(/东京/);
  expect(screen.getByRole('article', { name: /东京/ })).toHaveAttribute('aria-current', 'true');
  expect(save.mock.calls[0][0]).toHaveLength(8);
});

const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const testDraft = async () => act(async () => { click('测试连接'); });

it('detects the system proxy on both forms and shares the proxy draft', async () => {
  const { bridge } = host();
  bridge.saveConfig({ apiToken: '' });
  const detect = vi.spyOn(bridge, 'getSystemProxyInfo').mockResolvedValue({
    detected: true, proxyUrl: 'http://127.0.0.1:7890', protocol: 'http', source: 'env', summary: '',
  });
  render(<App />);
  const status = '系统代理：http://127.0.0.1:7890';
  expect(await screen.findByText(status)).toBeVisible();
  expect(screen.getByLabelText('网络代理').closest('details')).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('网络代理与高级设置'));
  expect(screen.getByLabelText('网络代理')).toHaveValue('system');
  change('网络代理', 'custom');
  change('代理地址', 'socks5://127.0.0.1:1080');
  await act(async () => { click('设置'); });
  expect(detect).toHaveBeenCalledTimes(2);
  expect(screen.getByText(status)).toBeVisible();
  expect(screen.getByLabelText('代理地址')).toHaveValue('socks5://127.0.0.1:1080');
  change('网络代理', 'direct');
  expect(screen.queryByLabelText('代理地址')).toBeNull();
  await act(async () => { click('取消'); });
  expect(screen.getByLabelText('网络代理')).toHaveValue('direct');
});

it('requires another successful test after mode, proxy URL or timeout edits', async () => {
  const { bridge } = host();
  const test = vi.spyOn(bridge, 'testConnection');
  render(<App />);
  click('设置');
  fireEvent.click(screen.getByText('网络代理与高级设置'));
  const save = screen.getByRole('button', { name: '保存设置' });
  change('网络代理', 'direct');
  expect(save).toBeDisabled();
  await testDraft();
  expect(save).toBeEnabled();
  change('网络代理', 'custom');
  change('代理地址', '127.0.0.1:7890');
  await testDraft();
  expect(screen.getByText(/请填写完整代理地址/)).toBeVisible();
  expect(test).toHaveBeenCalledTimes(1);
  for (const url of ['http://127.0.0.1:7890', 'socks5h://127.0.0.1:1080']) {
    change('代理地址', url);
    expect(save).toBeDisabled();
    await testDraft();
    expect(screen.getByText(/连接成功/)).toHaveTextContent('走线：自定义代理 ' + url);
    expect(save).toBeEnabled();
  }
  change('请求超时（秒）', '31');
  expect(screen.getByText(/3–30/)).toBeVisible();
  change('请求超时（秒）', '12');
  expect(save).toBeDisabled();
  await testDraft();
  expect(save).toBeEnabled();
  await act(async () => { click('保存设置'); });
  expect(bridge.loadConfig()).toMatchObject({ requestTimeoutSec: 12, requestTimeoutMs: 12000, proxyMode: 'custom' });
});

it('cancels immediately and ignores late test completion', async () => {
  const { bridge } = host();
  let finish!: () => void;
  const result = bridge.testConnection(bridge.loadConfig());
  vi.spyOn(bridge, 'testConnection').mockImplementationOnce(() =>
    new Promise((resolve) => { finish = () => resolve(result); }));
  const cancel = vi.spyOn(bridge, 'cancelTestConnection');
  render(<App />);
  await act(async () => { click('设置'); });
  change('网络代理', 'direct');
  click('测试连接');
  expect(screen.getByText(/最多 8s/)).toBeVisible();
  click('取消测试');
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '测试连接' })).toBeEnabled();
  await act(async () => finish());
  expect(screen.getByText('已取消连接测试')).toBeVisible();
  expect(screen.getByRole('button', { name: '保存设置' })).toBeDisabled();
});

it('reveals network options on timeout and shows bridge diagnostics on both views', async () => {
  const { bridge } = host();
  const failure = {
    ok: false, errorCode: 'TIMEOUT', message: '等待响应超过 8000 ms', latencyMs: 8000,
    httpStatus: 504, routeLabel: '直连',
  } as const;
  vi.spyOn(bridge, 'testConnection').mockResolvedValue({ ...failure, serverCount: 0, onlineCount: 0 });
  vi.spyOn(bridge, 'fetchSnapshot').mockResolvedValue({ ...failure, snapshot: null, notModified: false, warnings: [] });
  render(<App />);
  click('强制刷新');
  const diagnostic = /等待响应超过 8000 ms · HTTP 504 · 走线：直连 · 请检查网络代理设置/;
  expect(await screen.findByRole('alert')).toHaveTextContent(diagnostic);
  click('设置');
  await testDraft();
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(diagnostic);
  expect(screen.getByLabelText('网络代理').closest('details')).toHaveAttribute('open');
});

it('allows saving during a suspended refresh and discards its late failure', async () => {
  const { bridge, enter } = host();
  vi.spyOn(bridge, 'loadSnapshot').mockReturnValue(null);
  let rejectOld!: () => void;
  const fetch = vi.spyOn(bridge, 'fetchSnapshot').mockImplementationOnce(() =>
    new Promise((_, reject) => { rejectOld = () => reject(new Error()); }));
  render(<App />);
  enter();
  expect(fetch).toHaveBeenCalledWith({ force: false });
  click('设置');
  fireEvent.click(screen.getByText('高级设置'));
  expect(screen.getByRole('button', { name: '清除本地快照缓存' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
  change('网络代理', 'direct');
  await testDraft();
  await act(async () => { click('保存设置'); });
  expect(fetch).toHaveBeenNthCalledWith(2, { force: true });
  await act(async () => rejectOld());
  expect(cards()).toHaveLength(7);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the newest refresh busy when a superseded result arrives', async () => {
  const { bridge } = host();
  const fetch = vi.spyOn(bridge, 'fetchSnapshot');
  let finish!: () => void;
  fetch.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ ok: false, snapshot: null, notModified: false, latencyMs: 0, warnings: [] });
  })).mockImplementationOnce(() => new Promise(() => {}));
  render(<App />);
  click('强制刷新');
  click('强制刷新');
  await act(async () => finish());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(screen.getByText('刷新中')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('ensures main push and handles quick searches and pending selections', () => {
  const { bridge, api, enter } = host();
  const ensure = bridge.ensureMainPush = vi.fn(() => true);
  render(<App />);
  expect(ensure).toHaveBeenCalledOnce();
  enter('sm 日本', 'cfsm-quick-search');
  expect(api.setSubInputValue).toHaveBeenCalledWith('日本');
  bridge.consumePendingSelection = () => ({
    serverId: String(buildMockSnapshot().rawServers[0].id), query: 'xg', ts: Date.now(),
  });
  enter('sm xg', 'cfsm-quick-search');
  expect(screen.getByRole('dialog')).toHaveAccessibleName(/香港/);
});

it('clears cache while busy and ignores a late snapshot', async () => {
  const { bridge, enter } = host();
  vi.spyOn(bridge, 'loadSnapshot').mockReturnValue(buildMockSnapshot(Date.now() - 60000));
  let finish!: () => void;
  vi.spyOn(bridge, 'fetchSnapshot').mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({
      ok: true, snapshot: buildMockSnapshot(), notModified: false, warnings: [], latencyMs: 12,
    });
  }));
  render(<App />);
  enter();
  expect(screen.getByText('刷新中')).toBeVisible();
  click('设置');
  fireEvent.click(screen.getByText('高级设置'));
  click('清除本地快照缓存');
  expect(screen.getByText('已清除本地快照缓存')).toBeVisible();
  click('取消');
  await act(async () => finish());
  expect(screen.getByText('暂无本地快照')).toBeVisible();
  expect(screen.queryByText('刷新中')).toBeNull();
});
