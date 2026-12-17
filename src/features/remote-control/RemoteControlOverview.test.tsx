import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { EVENT } from "../../platform/events";

const mocks = vi.hoisted(() => ({
  getConnectorStatus: vi.fn(),
  setChannelConfig: vi.fn(),
  restartConnector: vi.fn(),
  startConnector: vi.fn(),
  emitUiEvent: vi.fn(async () => {}),
}));
vi.mock("../../api/channel", () => ({
  getConnectorStatus: mocks.getConnectorStatus,
  setChannelConfig: mocks.setChannelConfig,
  restartConnector: mocks.restartConnector,
  startConnector: mocks.startConnector,
}));
vi.mock("../../platform/emit", () => ({ emitUiEvent: mocks.emitUiEvent }));

import type { ChannelConfig } from "../../generated/commands";
import { CHANNEL_ACCOUNT_ERROR } from "../../platform/channelAccountErrorCodes";
import { RemoteControlOverview } from "./RemoteControlOverview";
import { useRemoteControlPageRequestStore } from "./remoteControlPageRequestStore";

const CONFIG = {
  enabled: true,
  accounts: [{ provider: "wechat", account_id: "wx-a", enabled: true, model_key: "m" }],
} as unknown as ChannelConfig;

const connector = (state: string, error_code: string | null = null) => ({
  schema_version: 1,
  state,
  attempt: 1,
  pid: null,
  error_code,
  retryable: false,
  updated_at: 0,
});

const MISSING = new Map([
  ["wechat:wx-a", CHANNEL_ACCOUNT_ERROR.CHANNEL_ACCOUNT_CREDENTIAL_MISSING],
]);

describe("RemoteControlOverview", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    vi.clearAllMocks();
    useRemoteControlPageRequestStore.setState({ seq: 0, accountId: null });
    mocks.setChannelConfig.mockImplementation(async (next: ChannelConfig) => next);
  });

  it("出错时显示人话和立即重试，不出现原始错误码，也没有启动 / 停止按钮", async () => {
    mocks.getConnectorStatus.mockResolvedValue(
      connector("failed", "CHANNEL_PROVIDER_LARK_SINGLE_ACCOUNT"),
    );
    mocks.restartConnector.mockResolvedValue(connector("healthy"));
    render(
      <RemoteControlOverview config={CONFIG} presence={{ "wx-a": true }} onConfig={vi.fn()} />,
    );
    expect(await screen.findByText("启动失败")).toBeTruthy();
    expect(screen.getByRole("alert")).toHaveTextContent("一台电脑只能连一个飞书账号");
    expect(screen.queryByText("CHANNEL_PROVIDER_LARK_SINGLE_ACCOUNT")).toBeNull();
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "立即重试" }));
    });
    expect(mocks.restartConnector).toHaveBeenCalledTimes(1);
  });

  it("开关开着但账号起不来：写「启动失败 · 1 个账号要处理」，不写「已停止」，下面不逐条列账号", async () => {
    mocks.getConnectorStatus.mockResolvedValue(connector("stopped"));
    render(
      <RemoteControlOverview
        config={CONFIG}
        presence={{ "wx-a": false }}
        onConfig={vi.fn()}
        accountCodes={MISSING}
      />,
    );
    const summary = await screen.findByTestId("connector-summary");
    expect(summary).toHaveTextContent("启动失败");
    expect(summary).toHaveTextContent("1 个账号要处理");
    expect(screen.queryByText("已停止")).toBeNull();
    // v4：问题只写在卡片上，状态条下面没有列表、也不出现账号名和问题原文。
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/wx-a/)).toBeNull();
    expect(screen.queryByText(/缺少凭据/)).toBeNull();
  });

  it("设置页：微信 token 过期（整体 degraded、没带账号）时状态条写连接异常并把这个账号算进要处理", async () => {
    mocks.getConnectorStatus.mockResolvedValue(
      connector("degraded", "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"),
    );
    render(
      <RemoteControlOverview
        config={CONFIG}
        presence={{ "wx-a": true }}
        onConfig={vi.fn()}
        variant="settings"
      />,
    );
    const summary = await screen.findByTestId("connector-summary");
    expect(summary).toHaveTextContent("连接异常");
    expect(summary).toHaveTextContent("1 个账号要处理");
    expect(screen.getByRole("alert")).toHaveTextContent("微信登录已失效");
    expect(screen.getByRole("button", { name: "立即重试" })).toBeTruthy();
  });

  it("右上「设置」跳到设置 › 接入", async () => {
    mocks.getConnectorStatus.mockResolvedValue(connector("healthy"));
    render(
      <RemoteControlOverview config={CONFIG} presence={{ "wx-a": true }} onConfig={vi.fn()} />,
    );
    expect(await screen.findByText("运行中")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(mocks.emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: "connect.overview",
    });
  });

  it("设置页变体给「打开远端控制」；从开到关只写配置，不启动连接器", async () => {
    mocks.getConnectorStatus.mockResolvedValue(null);
    const onConfig = vi.fn();
    render(
      <RemoteControlOverview
        config={CONFIG}
        presence={{}}
        onConfig={onConfig}
        variant="settings"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /打开远端控制/ }));
    expect(useRemoteControlPageRequestStore.getState().seq).toBe(1);
    fireEvent.click(screen.getByRole("switch", { name: "启用接入" }));
    await waitFor(() => expect(onConfig).toHaveBeenCalledWith({ ...CONFIG, enabled: false }));
    expect(mocks.startConnector).not.toHaveBeenCalled();
  });

  describe("开关从关到开", () => {
    const OFF = { ...CONFIG, enabled: false } as ChannelConfig;
    const toggleOn = async (onAccountsChanged = vi.fn()) => {
      const onConfig = vi.fn();
      render(
        <RemoteControlOverview
          config={OFF}
          presence={{}}
          onConfig={onConfig}
          onAccountsChanged={onAccountsChanged}
        />,
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("switch", { name: "启用接入" }));
      });
      return { onConfig, onAccountsChanged };
    };

    it("保存成功后启动连接器，并重新取账号状态", async () => {
      mocks.getConnectorStatus.mockResolvedValue(connector("stopped"));
      mocks.startConnector.mockResolvedValue(connector("healthy"));
      const { onConfig, onAccountsChanged } = await toggleOn();
      await waitFor(() => expect(mocks.startConnector).toHaveBeenCalledTimes(1));
      expect(onConfig).toHaveBeenCalledWith({ ...OFF, enabled: true });
      expect(onAccountsChanged).toHaveBeenCalled();
    });

    it("保存失败时不启动，按原样提示保存失败", async () => {
      mocks.getConnectorStatus.mockResolvedValue(connector("disabled"));
      mocks.setChannelConfig.mockRejectedValue(new Error("disk full"));
      await toggleOn();
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(mocks.startConnector).not.toHaveBeenCalled();
    });

    it("连接器已经在跑时不重复启动", async () => {
      mocks.getConnectorStatus.mockResolvedValue(connector("healthy"));
      await toggleOn();
      await waitFor(() => expect(mocks.setChannelConfig).toHaveBeenCalled());
      await waitFor(() => expect(mocks.getConnectorStatus).toHaveBeenCalled());
      expect(mocks.startConnector).not.toHaveBeenCalled();
    });

    it("启动失败时不弹错，交给状态条和卡片", async () => {
      mocks.getConnectorStatus.mockResolvedValue(connector("stopped"));
      mocks.startConnector.mockRejectedValue(
        new Error("No channel account has a stored credential"),
      );
      await toggleOn();
      await waitFor(() => expect(mocks.startConnector).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});
