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
  TestConnectionCandidate,
  TestConnectionResult,
} from './cfsm';

export interface CfsmBridge {
  getPlatform(): PlatformInfo;
  loadConfig(): PluginConfig;
  saveConfig(partial: Partial<PluginConfig>): SaveConfigResult;
  clearCache(): ClearCacheResult;
  loadSnapshot(): CachedSnapshot | null;
  fetchSnapshot(options?: FetchSnapshotOptions): Promise<FetchSnapshotResult>;
  testConnection(candidate: TestConnectionCandidate): Promise<TestConnectionResult>;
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
