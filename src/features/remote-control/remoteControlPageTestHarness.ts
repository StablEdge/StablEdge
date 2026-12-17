/**
 * RemoteControlPage 两组单测（卡片 / 详情）共用的夹具与 beforeEach 复位。
 * vi.mock 会被提升到各测试文件顶部，所以 mock 声明留在各测试文件里，这里只放数据和复位逻辑。
 */
import { vi, type Mock } from "vitest";
import { useRemoteControlStatusStore } from "./remoteControlStatusStore";

export interface RemoteControlPageMocks {
  getPending: Mock;
  hasSecret: Mock;
  setConfig: Mock;
  getMobileStatus: Mock;
  getInbound: Mock;
  getStatus: Mock;
}

export const TELEGRAM_ACCOUNT = {
  provider: "telegram" as const,
  account_id: "mobile-bot",
  enabled: true,
  outbound_peer_allowlist: [{ peer_id: "channel:abcdef", workspace_uuid: null }],
};

export const WECHAT_ACCOUNT = {
  provider: "wechat" as const,
  account_id: "wx-bot",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
};

export const connectorStatus = (state: string, error_code: string | null = null) => ({
  schema_version: 1,
  state,
  attempt: 0,
  pid: null,
  error_code,
  retryable: false,
  updated_at: 0,
});

export const MOBILE_STATUS = {
  enabled: true,
  listening: false,
  port: null,
  fingerprint: null,
  devices: [],
};

/** 原 describe 里的 beforeEach 主体，两组测试共用。 */
export function resetRemoteControlPageMocks(mocks: RemoteControlPageMocks) {
  vi.clearAllMocks();
  // 账号状态在全局 store 里，不随页面卸载清空；每个用例从空状态开始。
  useRemoteControlStatusStore.getState().reset();
  useRemoteControlStatusStore.setState({ pageViewers: 0 });
  mocks.getPending.mockResolvedValue([]);
  mocks.hasSecret.mockResolvedValue(true);
  mocks.setConfig.mockImplementation(async (next: unknown) => next);
  mocks.getMobileStatus.mockResolvedValue({ ...MOBILE_STATUS, beta_enabled: false });
  mocks.getInbound.mockResolvedValue([]);
  mocks.getStatus.mockResolvedValue(null);
}
