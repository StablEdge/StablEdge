import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAccountConfig } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  reauthorize: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
  restart: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  reauthorizeWechatAccount: mocks.reauthorize,
  createWechatAccount: mocks.create,
  cancelWechatQr: mocks.cancel,
  restartConnector: mocks.restart,
}));
vi.mock("./WechatQrStep", () => ({
  WechatQrStep: ({ onConfirmed }: { onConfirmed: (botId: string, sessionId: string) => void }) => (
    <button type="button" onClick={() => onConfirmed("fresh-bot", "session-1")}>
      scan
    </button>
  ),
}));
vi.mock("./ConnectionModelField", () => ({
  ConnectionModelField: ({ onChange }: { onChange: (key: string) => void }) => (
    <button type="button" onClick={() => onChange("picked")}>
      pick-model
    </button>
  ),
}));

import {
  LEGACY_WECHAT_REAUTH_IDENTITY_CHANGED,
  REAUTH_IDENTITY_CHANGED,
  WechatReauthDialog,
} from "./WechatReauthDialog";

const ACCOUNT = {
  provider: "wechat",
  account_id: "wx-bot",
  enabled: true,
  permission: "full",
  model_key: "kimi",
  allow_send_files: true,
  peer_approval: "manual",
  outbound_peer_allowlist: [{ peer_id: "p1", label: "老板", workspace_uuid: "ws-1" }],
} as unknown as ConnectorAccountConfig;
const SAVED = { enabled: true, accounts: [ACCOUNT] };
const identityChanged = (code = REAUTH_IDENTITY_CHANGED) =>
  new CommandError({
    code,
    message: "other user",
    retryable: false,
  });

describe("WechatReauthDialog（重新扫码在原卡片上换凭据）", () => {
  beforeEach(() => {
    mocks.reauthorize.mockReset().mockResolvedValue(SAVED);
    mocks.create.mockReset().mockResolvedValue(SAVED);
    mocks.cancel.mockReset().mockResolvedValue(undefined);
    mocks.restart.mockReset().mockResolvedValue(undefined);
  });

  it("扫码确认后带着原卡片的 account_id 原位替换，不新建账号，重启连接器并关闭", async () => {
    const onClose = vi.fn();
    const onConfigured = vi.fn();
    render(<WechatReauthDialog account={ACCOUNT} onClose={onClose} onConfigured={onConfigured} />);
    expect(screen.queryByRole("button", { name: "pick-model" })).toBeNull();
    expect(screen.queryByText("channel.permission.label")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "scan" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    // 已有模型不重传：宿主只在原账号没模型时才用这个参数。
    expect(mocks.reauthorize).toHaveBeenCalledWith("wx-bot", null, false);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.restart).toHaveBeenCalledTimes(1);
    expect(onConfigured).toHaveBeenCalledWith(SAVED);
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("账号原本没选模型：扫完先补选模型，选好才保存", async () => {
    const onClose = vi.fn();
    render(
      <WechatReauthDialog
        account={{ ...ACCOUNT, model_key: null }}
        onClose={onClose}
        onConfigured={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "scan" }));
    expect(mocks.reauthorize).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "pick-model" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.reauthorize).toHaveBeenCalledWith("wx-bot", "picked", false);
  });

  it("保存失败时留在这一屏显示原因，重试不必再扫", async () => {
    mocks.reauthorize.mockRejectedValue(new Error("boom"));
    const onClose = vi.fn();
    render(<WechatReauthDialog account={ACCOUNT} onClose={onClose} onConfigured={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "scan" }));

    await waitFor(() => expect(mocks.reauthorize).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.restart).not.toHaveBeenCalled();

    mocks.reauthorize.mockResolvedValue(SAVED);
    fireEvent.click(await screen.findByRole("button", { name: "channel.statusBar.retry" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.reauthorize).toHaveBeenCalledTimes(2);
  });

  it("换了微信号：宿主返回结果码，界面给出替换 / 新增二选一，不直接保存", async () => {
    mocks.reauthorize.mockRejectedValueOnce(identityChanged());
    const onClose = vi.fn();
    render(<WechatReauthDialog account={ACCOUNT} onClose={onClose} onConfigured={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "scan" }));

    expect(await screen.findByText("channel.reauth.identityChanged")).toBeTruthy();
    expect(screen.getByRole("button", { name: "channel.reauth.replace" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "channel.reauth.addNew" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it("旧版宿主回旧码名也认：同样给出替换 / 新增二选一", async () => {
    mocks.reauthorize.mockRejectedValueOnce(identityChanged(LEGACY_WECHAT_REAUTH_IDENTITY_CHANGED));
    render(<WechatReauthDialog account={ACCOUNT} onClose={vi.fn()} onConfigured={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "scan" }));

    expect(await screen.findByText("channel.reauth.identityChanged")).toBeTruthy();
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it("确认替换：以 confirmIdentityChange=true 重调，仍在原卡片上", async () => {
    mocks.reauthorize.mockRejectedValueOnce(identityChanged());
    const onClose = vi.fn();
    render(<WechatReauthDialog account={ACCOUNT} onClose={onClose} onConfigured={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "scan" }));
    fireEvent.click(await screen.findByRole("button", { name: "channel.reauth.replace" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.reauthorize).toHaveBeenLastCalledWith("wx-bot", null, true);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.restart).toHaveBeenCalledTimes(1);
  });

  it("改为新增：复用刚扫到的凭据建一张新卡片，沿用原权限档和模型，不再扫码", async () => {
    mocks.reauthorize.mockRejectedValueOnce(identityChanged());
    const onClose = vi.fn();
    render(<WechatReauthDialog account={ACCOUNT} onClose={onClose} onConfigured={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "scan" }));
    fireEvent.click(await screen.findByRole("button", { name: "channel.reauth.addNew" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith("full", "kimi");
    expect(mocks.reauthorize).toHaveBeenCalledTimes(1);
  });

  it("换号后取消：立即通知宿主丢掉暂存的凭据", async () => {
    mocks.reauthorize.mockRejectedValueOnce(identityChanged());
    const onClose = vi.fn();
    render(<WechatReauthDialog account={ACCOUNT} onClose={onClose} onConfigured={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "scan" }));
    fireEvent.click(await screen.findByRole("button", { name: "channel.reauth.cancel" }));

    expect(mocks.cancel).toHaveBeenCalledWith("session-1");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
