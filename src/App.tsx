import { useEffect, useMemo, useState } from 'react';
import { getBridge, isMockBridge } from './lib/mockBridge';
import { computeFleetStats, normalizeSnapshot } from './lib/normalizer';
import { buildSearchIndex, searchServers } from './lib/search';
import { formatPercent, formatRelativeTime, resolvePrimaryIp } from './lib/format';
import type { CachedSnapshot, PluginConfig } from './types/cfsm';

/**
 * Stage 1A 极简占位壳：用于校验构建链路与桥接契约，完整界面由 Stage 1B 实现。
 */
export default function App() {
  const bridge = useMemo(() => getBridge(), []);
  const mockMode = isMockBridge();
  const [config] = useState<PluginConfig>(() => bridge.loadConfig());
  const [snapshot, setSnapshot] = useState<CachedSnapshot | null>(() => bridge.loadSnapshot());
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!snapshot && config.baseUrl && config.apiToken) {
      void bridge.fetchSnapshot().then((res) => {
        if (res.ok && res.snapshot) {
          setSnapshot(res.snapshot);
        }
      });
    }
  }, [bridge, config.apiToken, config.baseUrl, snapshot]);

  const servers = useMemo(() => normalizeSnapshot(snapshot), [snapshot]);
  const stats = useMemo(() => computeFleetStats(servers), [servers]);
  const index = useMemo(() => buildSearchIndex(servers), [servers]);
  const matched = useMemo(
    () => searchServers(index, { query, includeHidden: config.showHiddenServers }),
    [config.showHiddenServers, index, query],
  );

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 p-4">
      <div className="max-w-3xl mx-auto space-y-3">
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h1 className="text-base font-semibold">CF-Server-Monitor uTools 插件</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {mockMode ? '浏览器预览模式（Mock 数据）' : `已连接桥接层 · ${config.baseUrl || '未配置面板地址'}`}
            </p>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            在线 {stats.online} / 总计 {stats.total} · {formatRelativeTime(snapshot?.fetchedAt)}
          </div>
        </header>

        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索节点名、拼音首字母、IP、DDNS、标签或分组..."
          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm outline-none focus:border-emerald-500"
        />

        <ul className="space-y-2">
          {matched.map(({ server }) => (
            <li
              key={server.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 flex items-center justify-between text-xs"
            >
              <div>
                <span className="font-medium">{server.name}</span>
                <span className="ml-2 text-slate-500">{server.group} · {server.region || '--'}</span>
              </div>
              <div className="text-slate-500 space-x-2">
                <span>CPU {formatPercent(server.cpuPercent, 0)}</span>
                <span>RAM {formatPercent(server.ramPercent, 0)}</span>
                <span>{resolvePrimaryIp(server, config.preferredIpVersion) || '--'}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
