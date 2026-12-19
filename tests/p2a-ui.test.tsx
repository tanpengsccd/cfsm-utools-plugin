import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import App from '../src/App';
import { createMockBridge } from '../src/lib/mockBridge';
import { buildTokenApplyUrl } from '../src/lib/format';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  delete window.cfsmBridge;
  delete window.__CFSM_MOCK_SCOPE__;
  delete window.__CFSM_MOCK_CLIPBOARD__;
  localStorage.clear();
  vi.useRealTimers();
});
function setup(scope: 'read' | 'full' = 'full', delay = 10) {
  window.__CFSM_MOCK_SCOPE__ = scope;
  const b = (window.cfsmBridge = createMockBridge());
  b.saveConfig({ dangerUndoDelaySec: delay });
  vi.spyOn(b, 'openExternal').mockImplementation((url) => ({ ok: true, url }));
  vi.spyOn(b, 'fetchSnapshot');
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return b;
}
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const more = () => fireEvent.click(screen.getAllByRole('button', { name: /更多操作/ })[0]);
const key = (key: string) => fireEvent.keyDown(window, { key });
const fill = (target: HTMLElement, value: string) => fireEvent.change(target, { target: { value } });
const base = 'https://panel.example.com';
it('offers a full token without disabling writes or hiding inspection', async () => {
  const b = setup('read');
  click('只读');
  expect(screen.getByText(/只读 read/)).toBeVisible();
  key('Escape');
  for (const label of ['+ 新增', '排序', '全量 DDNS']) {
    expect(button(label)).toBeEnabled();
    expect(button(label).querySelector('svg')).toHaveAttribute('width', '12');
  }
  click('+ 新增');
  expect(screen.getByRole('alert')).toHaveTextContent('scope: full');
  click('去面板申请读写 Token ↗');
  expect(b.openExternal).toHaveBeenCalledWith(
    buildTokenApplyUrl(base, { scope: 'full', name: 'uTools CFSM Write' }),
  );
  click('关闭提示');
  more();
  for (const label of ['编辑', 'DDNS', '安装命令', '删除']) {
    expect(button(label)).toBeEnabled();
    expect(button(label).querySelector('svg')).toHaveAttribute('width', '12');
  }
  vi.spyOn(b, 'getServerDetail').mockResolvedValue({
    ok: true,
    data: {
      server: { name: 'Demo', tags: ['Demo'], billing_cycle: 'half_year', traffic_calc_type: 'max' },
      asset_meta: null,
      ddns: null,
      probe_health: null,
    },
  });
  click('查看完整配置');
  expect(await screen.findByLabelText('节点名称')).toHaveAttribute('readonly');
  expect(screen.getByText(/当前为只读模式/)).toBeVisible();
  expect(screen.queryByText('保存修改')).toBeNull();
  expect(screen.getByText('Demo', { selector: 'span' })).toHaveClass('chip');
  click('财务与流量');
  expect(screen.getByLabelText('计费周期')).toHaveValue('半年付');
  expect(screen.getByLabelText('计费方式')).toHaveValue('取最大单向');
  key('Escape');
  for (const k of ['e', 'd', 'c']) {
    key(k);
    expect(screen.getByRole('alert')).toBeVisible();
    click('关闭提示');
  }
});
it('only reads the clipboard on focus and requires a tested replacement', async () => {
  const b = setup('read');
  const test = vi.spyOn(b, 'testConnection');
  const probe = vi.spyOn(b, 'probeTokenMeta');
  window.__CFSM_MOCK_CLIPBOARD__ = 'cfsm_demo_token_placeholder';
  fireEvent.focus(window);
  fireEvent(document, new Event('visibilitychange'));
  expect(b.fetchSnapshot).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
  click('填入并测试');
  expect(screen.getByLabelText('只读 API Token')).toHaveValue(window.__CFSM_MOCK_CLIPBOARD__);
  expect(test).not.toHaveBeenCalled();
  expect(button('保存设置')).toBeDisabled();
  click('测试连接');
  expect(await screen.findByText(/只读 read/)).toBeVisible();
  expect(button('保存设置')).toBeEnabled();
});
it('creates with inline install command and requests another only on OS change', async () => {
  const b = setup(),
    create = vi.spyOn(b, 'createServer'),
    agent = vi.spyOn(b, 'getAgentCommand');
  click('+ 新增');
  fill(screen.getByLabelText('节点名称'), 'Demo');
  click('创建节点');
  await screen.findByText('探针安装命令就绪');
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      include_install_command: true,
      install_options: expect.objectContaining({ target_os: 'linux' }),
    }),
  );
  expect(agent).not.toHaveBeenCalled();
  expect(b.fetchSnapshot).not.toHaveBeenCalled();
  fill(screen.getByLabelText('目标系统'), 'windows');
  await screen.findByText('复制命令');
  expect(agent).toHaveBeenCalledTimes(1);
});
it('hydrates once in StrictMode and submits only changed fields after confirming shutdown', async () => {
  const b = setup(),
    get = vi.spyOn(b, 'getServerDetail').mockResolvedValue({
      ok: true,
      data: {
        server: { name: 'Authority', traffic_limit: 100 },
        asset_meta: { provider: 'Private' },
        ddns: null,
        probe_health: null,
      },
    }),
    update = vi.spyOn(b, 'updateServer');
  key('e');
  expect(button('保存修改')).toBeDisabled();
  expect(await screen.findByLabelText('节点名称')).toHaveValue('Authority');
  expect(get).toHaveBeenCalledTimes(1);
  click('CMDB 资产');
  expect(screen.getByLabelText('服务商')).toHaveValue('Private');
  fill(screen.getByLabelText('扩展 JSON'), '{');
  expect(button('保存修改')).toBeDisabled();
  fill(screen.getByLabelText('扩展 JSON'), '');
  click('财务与流量');
  fill(screen.getByLabelText('超限策略'), 'shutdown');
  click('保存修改');
  expect(update).not.toHaveBeenCalled();
  key('Escape');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  click('保存修改');
  click('确认修改');
  await screen.findByText('节点已更新');
  expect(update).toHaveBeenCalledWith(get.mock.calls[0][0], { traffic_overage_action: 'shutdown' });
  expect(b.fetchSnapshot).toHaveBeenCalledTimes(1);
});
it('validates FQDNs and locks proxied TTL', async () => {
  const b = setup(),
    save = vi.spyOn(b, 'updateServerDdns');
  key('d');
  const field = screen.getByLabelText(/FQDN/);
  fill(field, 'invalid');
  expect(button('保存配置')).toBeDisabled();
  fill(field, 'panel.example.com, panel.example.com\n panel.example.com');
  const toggle = screen.getByLabelText('小黄云代理') as HTMLInputElement;
  if (!toggle.checked) fireEvent.click(toggle);
  expect(screen.getByLabelText('TTL')).toBeDisabled();
  expect(screen.getByLabelText('TTL')).toHaveValue('1');
  expect(screen.getByText(/小黄云代理要求 TTL/)).toHaveClass('warning');
  expect(
    within(screen.getByLabelText('记录类型'))
      .getAllByRole('option')
      .map((o) => o.textContent),
  ).toEqual(['仅 IPv4 (A)', '仅 IPv6 (AAAA)', '双栈 (A + AAAA)']);
  click('保存配置');
  await screen.findByText('DDNS 已保存');
  expect(save).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ ttl: 1, proxied: true, domains: ['panel.example.com'] }),
  );
});
function confirmDelete(delay = 10) {
  const name = screen.getAllByRole('article')[0].getAttribute('aria-label')!;
  more();
  click('删除');
  const field = screen.getByLabelText(/输入节点名称/);
  fill(field, name + ' ');
  expect(button('确认删除')).toBeDisabled();
  fill(field, name);
  if (!delay) {
    expect(screen.getByText(/确认后将立即永久删除，无法撤回/)).toBeVisible();
    expect(screen.queryByText(/秒可撤回/)).toBeNull();
  }
  click('确认删除');
}
it('cancels deletion across dialogs without a request and commits only after 10 seconds', async () => {
  vi.useFakeTimers();
  const b = setup(),
    remove = vi.spyOn(b, 'deleteServer');
  confirmDelete();
  act(() => vi.advanceTimersByTime(9000));
  click('读写');
  expect(within(screen.getByRole('dialog')).getByText('撤回删除')).toBeVisible();
  click('撤回删除');
  act(() => vi.advanceTimersByTime(2000));
  expect(remove).not.toHaveBeenCalled();
  expect(b.fetchSnapshot).not.toHaveBeenCalled();
  key('Escape');
  confirmDelete();
  act(() => vi.advanceTimersByTime(9999));
  expect(remove).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(remove).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
});
it('immediately deletes when delay is zero', async () => {
  const b = setup('full', 0),
    remove = vi.spyOn(b, 'deleteServer');
  confirmDelete(0);
  expect(screen.queryByText('撤回删除')).toBeNull();
  expect(remove).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
  await screen.findByText(/已删除「/);
});
it('reorders the whole fleet locally and saves once', async () => {
  const b = setup(),
    save = vi.spyOn(b, 'reorderServers');
  click('在线 6');
  click('排序');
  click('清空筛选并开始排序');
  fireEvent.click(screen.getAllByText('↓')[0]);
  fireEvent.keyDown(window, { altKey: true, key: 'ArrowDown' });
  expect(save).not.toHaveBeenCalled();
  click('保存排序');
  await screen.findByText('排序已保存');
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0]).toHaveLength(8);
});
it('downgrades on a runtime 403 and never sends another write', async () => {
  const b = setup(),
    sync = vi
      .spyOn(b, 'syncDdns')
      .mockResolvedValue({ ok: false, code: 'FORBIDDEN_READONLY', message: '只读' });
  click('全量 DDNS');
  expect(sync).not.toHaveBeenCalled();
  click('确认同步');
  await screen.findByText('只读');
  expect(screen.getByRole('alert')).toHaveTextContent('全量 DDNS');
  click('全量 DDNS');
  expect(sync).toHaveBeenCalledTimes(1);
});
it('routes all web links through canonical admin destinations', () => {
  const b = setup('read');
  click('Web 管理端 ↗');
  const buttons = within(screen.getByRole('dialog')).getAllByRole('button', { name: /↗/ });
  expect(buttons).toHaveLength(7);
  buttons.forEach((el) => fireEvent.click(el));
  const urls = vi.mocked(b.openExternal).mock.calls.map(([url]) => url);
  expect(urls).toEqual(
    [
      'settings&section=security',
      'api_tokens',
      'settings&section=cloudflare',
      'settings&section=notifications',
      'apiMcp',
      'database',
      'themeStore',
    ].map((v) => base + '/admin?tab=' + v),
  );
  expect(urls.join()).not.toMatch(/tab=(alerts|audit)/);
});
it('validates automatic discovery and exposes the web fallback when disabled', async () => {
  window.history.replaceState(null, '', '?mockAutoDiscovery=0');
  const b = setup();
  const auto = vi.spyOn(b, 'getAutoDiscoveryCommand');
  click('+ 新增');
  click('自动发现脚本');
  expect(screen.getByLabelText('安装方式')).toHaveDisplayValue('当前用户');
  fill(screen.getByLabelText('安装方式'), 'cfsm-user');
  expect(screen.getByLabelText('安装方式')).toHaveDisplayValue('专用 cfsm 用户');
  fill(screen.getByLabelText('目标系统'), 'mac');
  fill(screen.getByLabelText('自定义名称'), 'Demo');
  click('生成脚本');
  await screen.findByText('去 Web 端开启 ↗');
  expect(auto).toHaveBeenCalledWith(
    expect.objectContaining({ target_os: 'mac', name: 'Demo', install_mode: 'cfsm-user' }),
  );
  click('去 Web 端开启 ↗');
  expect(b.openExternal).toHaveBeenCalledWith(base + '/admin?tab=settings&section=display');
});
it('requires an explicit confirmation for traffic offsets and guards input shortcuts', async () => {
  const b = setup(),
    update = vi.spyOn(b, 'updateServer');
  key('e');
  const name = await screen.findByLabelText('节点名称');
  for (const k of ['e', 'd', 's', 'c', 'r', 'Enter']) fireEvent.keyDown(name, { key: k });
  expect(b.fetchSnapshot).not.toHaveBeenCalled();
  click('财务与流量');
  fill(screen.getByLabelText(/入站流量修正值/), '2');
  click('保存修改');
  expect(update).not.toHaveBeenCalled();
  click('确认修改');
  await screen.findByText('节点已更新');
  expect(update).toHaveBeenCalledWith(expect.any(String), { rx_correction: 2 });
});
it('syncs one node with force and only refreshes once', async () => {
  const b = setup(),
    sync = vi.spyOn(b, 'syncDdns');
  key('d');
  click('立即同步');
  await screen.findByText(/同步 .*变更 .*失败 .*跳过/);
  expect(sync).toHaveBeenCalledExactlyOnceWith({ serverId: expect.any(String), force: true });
  expect(b.fetchSnapshot).toHaveBeenCalledTimes(1);
});
it('gets uninstall commands on demand and handles immediate execution', async () => {
  const b = setup(),
    cmd = vi.spyOn(b, 'getAgentCommand'),
    remove = vi.spyOn(b, 'deleteServer');
  const name = screen.getAllByRole('article')[0].getAttribute('aria-label')!;
  more();
  click('删除');
  expect(cmd).not.toHaveBeenCalled();
  fill(screen.getByLabelText('目标系统'), 'windows');
  click('获取卸载命令');
  await screen.findByText('复制命令');
  expect(cmd).toHaveBeenCalledWith(expect.any(String), { mode: 'uninstall', target_os: 'windows' });
  fill(screen.getByLabelText(/输入节点名称/), name);
  click('确认删除');
  expect(remove).not.toHaveBeenCalled();
  click('立即执行');
  await screen.findByText(/已删除「/);
  expect(remove).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
});
it('dismisses the read notice after 4.5 seconds and ignores declined clipboard tokens', () => {
  vi.useFakeTimers();
  setup('read');
  window.__CFSM_MOCK_CLIPBOARD__ = 'cfsm_demo_token_placeholder';
  fireEvent.focus(window);
  click('忽略');
  fireEvent.focus(window);
  expect(screen.queryByText('忽略')).toBeNull();
  key('e');
  act(() => vi.advanceTimersByTime(4499));
  expect(screen.getByRole('alert')).toBeVisible();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('describes visibility changes and localizes all billing and traffic options', async () => {
  setup();
  key('e');
  const hidden = await screen.findByLabelText('隐藏节点（开启后不对访客展示）');
  fireEvent.click(hidden);
  expect(screen.getByLabelText('已隐藏（取消勾选以恢复显示）')).toBeChecked();
  click('财务与流量');
  const labels = (name: string) =>
    within(screen.getByLabelText(name))
      .getAllByRole('option')
      .map((o) => o.textContent);
  expect(labels('计费周期')).toEqual([
    '月付',
    '季付',
    '半年付',
    '年付',
    '两年付',
    '三年付',
    '四年付',
    '五年付',
  ]);
  expect(labels('计费方式')).toEqual(['双向总计', '仅出站', '仅入站', '取最大单向']);
});
