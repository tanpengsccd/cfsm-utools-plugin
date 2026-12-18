/// <reference types="utools-api-types" />

import type {
  CachedSnapshot,
  ClearCacheResult,
  FetchSnapshotOptions,
  FetchSnapshotResult,
  OpenExternalResult,
  OpenSshResult,
  PlatformInfo,
  PluginConfig,
  SaveConfigResult,
  SshTarget,
  SystemProxyInfo,
  TestConnectionCandidate,
  TestConnectionResult,
} from './cfsm';

export interface PendingSelection {
  serverId?: string;
  action?: 'select-server' | 'open-settings' | 'open-search';
  query: string;
  ts: number;
}

export interface CfsmBridge {
  ensureMainPush?(): boolean;
  consumePendingSelection?(): PendingSelection | null;
  saveSearchCache?(entries: ReturnType<typeof import('../lib/search').buildPushIndex>, snapshot: CachedSnapshot): void;
  onBackgroundSnapshot?(listener: (snapshot: CachedSnapshot) => void): () => void;
  getPlatform(): PlatformInfo;
  getSystemProxyInfo(options?: { force?: boolean }): Promise<SystemProxyInfo>;
  loadConfig(): PluginConfig;
  saveConfig(partial: Partial<PluginConfig>): SaveConfigResult;
  clearCache(): ClearCacheResult;
  loadSnapshot(): CachedSnapshot | null;
  fetchSnapshot(options?: FetchSnapshotOptions): Promise<FetchSnapshotResult>;
  testConnection(candidate: TestConnectionCandidate): Promise<TestConnectionResult>;
  cancelTestConnection(): boolean;
  copyText(text: string): boolean;
  openExternal(url: string): OpenExternalResult;
  openSshTerminal(target: SshTarget): Promise<OpenSshResult>;
}

export interface ExtendedUToolsApi extends UToolsApi {
  getPluginLocalDataPath?: () => string;
  getPluginTempPath?: () => string;
}

declare global {
  interface Window {
    __cfsmPreloadError?: string;
    cfsmBridge?: CfsmBridge;
    utools?: ExtendedUToolsApi;
  }
}
