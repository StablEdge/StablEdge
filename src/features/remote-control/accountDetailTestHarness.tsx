/**
 * 账号详情两组单测（说明位置 / 修复入口与页脚）共用的夹具与渲染。
 * vi.mock 会被提升到各测试文件顶部，所以 mock 声明留在各测试文件里，这里只放数据和渲染。
 */
import { render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import type { ConnectorAccountConfig } from "../../generated/commands";
import type { AccountHealth } from "./accountHealth";
import { RemoteControlAccountDetail, type DetailTab } from "./RemoteControlAccountDetail";

export const WECHAT = {
  provider: "wechat",
  account_id: "wx-bot",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
} as unknown as ConnectorAccountConfig;
export const TELEGRAM = {
  ...WECHAT,
  provider: "telegram",
  account_id: "tg-bot",
} as ConnectorAccountConfig;

export const SLACK = {
  ...WECHAT,
  provider: "slack",
  account_id: "slack-bot",
} as ConnectorAccountConfig;

export const WEBHOOK = {
  ...WECHAT,
  provider: "webhook",
  account_id: "hook-1",
} as ConnectorAccountConfig;

export const health = (patch: Partial<AccountHealth>): AccountHealth => ({
  tag: "ok",
  problem: null,
  code: null,
  action: null,
  pending: 0,
  retry: false,
  ...patch,
});

export function renderDetail(
  account: ConnectorAccountConfig,
  h: AccountHealth,
  extra: {
    initialTab?: DetailTab;
    secretPresent?: boolean;
    onRescan?: () => void;
    onRetry?: () => void;
  } = {},
) {
  const onPatch = vi.fn().mockResolvedValue(true);
  const onSaveSecret = vi.fn<(secret: string) => Promise<boolean>>().mockResolvedValue(true);
  render(
    <RemoteControlAccountDetail
      account={account}
      health={h}
      initialTab={extra.initialTab}
      pending={[]}
      secretPresent={extra.secretPresent ?? true}
      workspaces={[]}
      busy={false}
      failure={null}
      connectorBusy={false}
      onClose={vi.fn()}
      onPatch={onPatch}
      onSaveSecret={onSaveSecret}
      onApprove={vi.fn()}
      onIgnore={vi.fn()}
      onRescan={extra.onRescan ?? vi.fn()}
      onRetry={extra.onRetry ?? vi.fn()}
      onCopyDiagnostics={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
  return { detail: within(screen.getByRole("dialog")), onPatch, onSaveSecret };
}

/** 说明所在的那个区块（`DetailBox` 的 section）。 */
export const boxOf = (node: HTMLElement) => node.closest("section") as HTMLElement;
