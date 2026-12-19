/// <reference types="utools-api-types" />

import type {
  AgentCommandOptions,
  AgentCommandResult,
  AutoDiscoveryCommandOptions,
  BridgeResult,
  CachedSnapshot,
  ClearCacheResult,
  DdnsSyncPayload,
  DdnsSyncResult,
  DdnsUpdatePayload,
  FetchSnapshotOptions,
  FetchSnapshotResult,
  OpenExternalResult,
  OpenSshResult,
  PlatformInfo,
  PluginConfig,
  RawCfsmServer,
  RawDdnsItem,
  SaveConfigResult,
  ServerCreatePayload,
  ServerDetailData,
  ServerPatchPayload,
  SshTarget,
  SystemProxyInfo,
  TestConnectionCandidate,
  TestConnectionResult,
  TokenMeta,
  TokenScope,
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
  readClipboardText(): string;
  openExternal(url: string): OpenExternalResult;
  openSshTerminal(target: SshTarget): Promise<OpenSshResult>;

  // Phase 2A 权限探测与 L1 核心写引擎
  probeTokenMeta(input?: Partial<PluginConfig>): Promise<BridgeResult<TokenMeta>>;
  getServerDetail(serverId: string): Promise<BridgeResult<ServerDetailData>>;
  createServer(
    payload: ServerCreatePayload,
  ): Promise<BridgeResult<{ server: RawCfsmServer; installCommand?: AgentCommandResult | null }>>;
  updateServer(
    serverId: string,
    patch: ServerPatchPayload,
  ): Promise<BridgeResult<{ server: RawCfsmServer }>>;
  deleteServer(
    serverId: string,
    confirm: true,
  ): Promise<BridgeResult<{ deletedId: string }>>;
  reorderServers(orderedIds: string[]): Promise<BridgeResult<{ orderedIds: string[] }>>;
  getAgentCommand(
    serverId: string,
    options: AgentCommandOptions,
  ): Promise<BridgeResult<AgentCommandResult>>;
  getAutoDiscoveryCommand(
    options: AutoDiscoveryCommandOptions,
  ): Promise<BridgeResult<AgentCommandResult>>;
  updateServerDdns(
    serverId: string,
    payload: DdnsUpdatePayload,
  ): Promise<BridgeResult<{ ddns: RawDdnsItem }>>;
  syncDdns(payload?: DdnsSyncPayload): Promise<BridgeResult<DdnsSyncResult>>;
}

export interface ExtendedUToolsApi extends UToolsApi {
  getPluginLocalDataPath?: () => string;
  getPluginTempPath?: () => string;
}

declare global {
  interface Window {
    __cfsmPreloadError?: string;
    __CFSM_MOCK_SCOPE__?: TokenScope;
    __CFSM_MOCK_CLIPBOARD__?: string;
    cfsmBridge?: CfsmBridge;
    utools?: ExtendedUToolsApi;
  }
}
