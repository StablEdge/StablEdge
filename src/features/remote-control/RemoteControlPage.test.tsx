import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EVENT } from "../../platform/events";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../shared/ui/pageHeaderStyles";
import * as catalog from "../../components/Skills/catalogCardStyles";

const mocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  getPending: vi.fn(),
  hasSecret: vi.fn(),
  setConfig: vi.fn(),
  getMobileStatus: vi.fn(),
  getInbound: vi.fn(),
  getStatus: vi.fn(),
  restart: vi.fn(),
  start: vi.fn(),
  emitUiEvent: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/channel", () => ({
  getChannelConfig: mocks.getConfig,
  getPendingPeers: mocks.getPending,
  hasChannelSecret: mocks.hasSecret,
  approvePeer: vi.fn(),
  deleteChannelAccount: vi.fn(),
  ignorePeer: vi.fn(),
  setChannelConfig: mocks.setConfig,
  setChannelSecret: vi.fn(),
  getAccountInboundStatus: mocks.getInbound,
  getConnectorStatus: mocks.getStatus,
  restartConnector: mocks.restart,
  startConnector: mocks.start,
}));
vi.mock("../../platform/emit", () => ({ emitUiEvent: mocks.emitUiEvent }));
vi.mock("../../api/mobile", () => ({
  getMobileStatus: mocks.getMobileStatus,
  setMobileBetaEnabled: vi.fn(),
}));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("./RemoteControlSetupWizard", () => ({
  RemoteControlSetupWizard: () => <div role="dialog">wizard</div>,
}));
vi.mock("./WechatReauthDialog", () => ({
  WechatReauthDialog: ({ account }: { account: { account_id: string } }) => (
    <div role="dialog">reauth:{account.account_id}</div>
  ),
}));
vi.mock("./ChannelPendingPeers", () => ({
  ChannelPendingPeers: () => <div>pending-peers</div>,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: (select: (store: unknown) => unknown) =>
    select({
      state: {
        workspaces: [
          { uuid: "ws-1", name: "独立项目", kind: "local" },
          { uuid: "ws-2", name: "联调组", kind: "composite" },
        ],
      },
      load: vi.fn().mockResolvedValue(undefined),
    }),
}));

import { RemoteControlPage } from "./RemoteControlPage";
import {
  MOBILE_STATUS,
  TELEGRAM_ACCOUNT,
  WECHAT_ACCOUNT,
  connectorStatus,
  resetRemoteControlPageMocks,
} from "./remoteControlPageTestHarness";

// 一级页、卡片与网格；账号详情和提示条见 RemoteControlPage.detail.test.tsx。
describe("RemoteControlPage", () => {
  beforeEach(() => resetRemoteControlPageMocks(mocks));

  it("一级页没有顶部状态条：飞书账号没建立收消息连接只写在那张卡上，开关和「设置」在标题行", async () => {
    const lark = (accountId: string) => ({
      provider: "lark" as const,
      account_id: accountId,
      enabled: true,
      model_key: "m",
      outbound_peer_allowlist: [],
    });
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [lark("cli_a"), lark("cli_b")],
    });
    mocks.getStatus.mockResolvedValue({
      schema_version: 1,
      state: "healthy",
      attempt: 0,
      pid: 1,
      error_code: null,
      retryable: false,
      updated_at: 0,
    });
    mocks.getInbound.mockResolvedValue([
      { provider: "lark", account_id: "cli_b", error_code: "CHANNEL_PROVIDER_LARK_CONNECT_FAILED" },
    ]);
    render(<RemoteControlPage />);

    await waitFor(() =>
      expect(screen.getByText("channel.accountTag.unreachable")).toBeInTheDocument(),
    );
    // 状态条整行不在了：没有「接入 · 运行中」、没有「N 个账号要处理」。
    expect(screen.queryByTestId("connector-summary")).toBeNull();
    expect(screen.queryByText("channel.statusBar.title")).toBeNull();
    expect(screen.queryByText("channel.statusBar.attention")).toBeNull();
    expect(screen.queryByRole("list", { name: "channel.issues.title" })).toBeNull();
    // 开关和「设置」在标题行里。
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("switch", { name: "channel.statusBar.enable" })).toBeChecked();
    fireEvent.click(within(header).getByRole("button", { name: "channel.statusBar.settings" }));
    expect(mocks.emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, {
      tab: "connect.overview",
    });
  });

  it("标题行的总开关：从开到关只写配置不启动；从关到开保存后启动连接器", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    mocks.getStatus.mockResolvedValue(connectorStatus("stopped"));
    mocks.start.mockResolvedValue(connectorStatus("healthy"));
    const { unmount } = render(<RemoteControlPage />);

    const on = await screen.findByRole("switch", { name: "channel.statusBar.enable" });
    expect(on).toBeChecked();
    fireEvent.click(on);
    // 关总开关要先确认一次（稿 11-06）：没确认前不写配置。
    const confirm = await screen.findByRole("button", { name: "channel.master.confirmOk" });
    expect(mocks.setConfig).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mocks.setConfig).toHaveBeenCalledWith(expect.objectContaining({ enabled: false })),
    );
    expect(mocks.start).not.toHaveBeenCalled();
    unmount();

    mocks.getConfig.mockResolvedValue({ enabled: false, accounts: [TELEGRAM_ACCOUNT] });
    render(<RemoteControlPage />);
    const off = await screen.findByRole("switch", { name: "channel.statusBar.enable" });
    await waitFor(() => expect(off).not.toBeChecked());
    fireEvent.click(off);
    await waitFor(() =>
      expect(mocks.setConfig).toHaveBeenCalledWith(expect.objectContaining({ enabled: true })),
    );
    await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1));
  });

  it("回归：微信 token 过期（连接器 degraded、账本里没账号）时卡片标「登录失效」，只给「重新扫码」（F1）", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [WECHAT_ACCOUNT] });
    mocks.getStatus.mockResolvedValue(
      connectorStatus("degraded", "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"),
    );
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.wechat/ });
    await waitFor(() =>
      expect(within(card).getByText("channel.accountTag.expired")).toBeInTheDocument(),
    );
    expect(within(card).queryByText("channel.accountTag.ok")).toBeNull();
    expect(within(card).queryByText("channel.accountTag.unreachable")).toBeNull();
    const fix = within(card).getByTestId("account-fix");
    // 标签已经说清楚了，底部不再重复一句原因，也没有「立即重试」：重启连接器救不回失效的登录。
    expect(fix).not.toHaveTextContent("channel.errorCode.CHANNEL_PROVIDER_WECHAT_TOKEN_STALE");
    expect(within(fix).getAllByRole("button")).toHaveLength(1);
    expect(within(fix).queryByRole("button", { name: "channel.statusBar.retry" })).toBeNull();
    // 只进扫码这一步（带着这个账号），不是全新的添加向导（F2）。
    fireEvent.click(within(fix).getByRole("button", { name: "channel.issues.actionRescan" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(`reauth:${WECHAT_ACCOUNT.account_id}`);
  });

  it("网络类故障（非凭据问题）卡片标「连不上」写原因，只给「立即重试」一个按钮", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [WECHAT_ACCOUNT] });
    mocks.getStatus.mockResolvedValue(
      connectorStatus("failed", "CHANNEL_PROVIDER_TRANSPORT_FAILED"),
    );
    mocks.restart.mockResolvedValue(connectorStatus("healthy"));
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.wechat/ });
    await waitFor(() =>
      expect(within(card).getByText("channel.accountTag.unreachable")).toBeInTheDocument(),
    );
    const fix = within(card).getByTestId("account-fix");
    expect(within(fix).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(fix).getByRole("button", { name: "channel.statusBar.retry" }));
    await waitFor(() => expect(mocks.restart).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(within(card).getByText("channel.accountTag.ok")).toBeInTheDocument(),
    );
  });

  it("微信正常时「重新扫码」收在卡片「…」菜单里，不顺带打开详情", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [WECHAT_ACCOUNT] });
    mocks.getStatus.mockResolvedValue(connectorStatus("healthy"));
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.wechat/ });
    await waitFor(() =>
      expect(within(card).getByText("channel.accountTag.ok")).toBeInTheDocument(),
    );
    expect(within(card).queryByTestId("account-fix")).toBeNull();
    expect(within(card).queryByRole("button", { name: "channel.issues.actionRescan" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "channel.remoteControl.cardMore" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "channel.issues.actionRescan" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(`reauth:${WECHAT_ACCOUNT.account_id}`);
    expect(screen.queryByLabelText("channel.remoteControl.rawIds")).toBeNull();
  });

  it("连接器整体出错且定位不到账号：每张启用的卡片都显示异常，页面顶部没有横幅", async () => {
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [{ ...TELEGRAM_ACCOUNT, model_key: "m" }, WECHAT_ACCOUNT],
    });
    mocks.getStatus.mockResolvedValue(
      connectorStatus("failed", "CHANNEL_PROVIDER_TRANSPORT_FAILED"),
    );
    render(<RemoteControlPage />);

    await waitFor(() => expect(screen.getAllByTestId("account-fix")).toHaveLength(2));
    expect(screen.getAllByText("channel.accountTag.unreachable")).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("手机卡与账号卡同一个网格、同一种卡片，点开是手机面板", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    mocks.getMobileStatus.mockResolvedValue({
      ...MOBILE_STATUS,
      beta_enabled: true,
      devices: [{ online: true }, { online: false }],
    });
    render(<RemoteControlPage />);

    const mobile = await screen.findByRole("button", { name: "channel.mobile.title" });
    const telegram = screen.getByRole("button", { name: /channel.providerName.telegram/ });
    expect(mobile.parentElement).toBe(telegram.parentElement);
    expect(mobile.className).toBe(telegram.className);
    expect(mobile).toHaveTextContent("channel.mobile.cardSummary");
    expect(mobile).toHaveTextContent("channel.mobile.statusOnline");
  });

  it("只在没建立收消息连接的那个飞书账号卡片上标「连不上」并给提示条（v4）", async () => {
    const lark = (accountId: string) => ({
      provider: "lark" as const,
      account_id: accountId,
      enabled: true,
      model_key: "m",
      outbound_peer_allowlist: [],
    });
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [lark("cli_a"), lark("cli_b")],
    });
    mocks.getInbound.mockResolvedValue([
      { provider: "lark", account_id: "cli_b", error_code: "CHANNEL_PROVIDER_LARK_CONNECT_FAILED" },
    ]);
    render(<RemoteControlPage />);

    const cards = await screen.findAllByRole("button", { name: /channel.providerName.lark/ });
    const [healthy, broken] = ["cli_a", "cli_b"].map(
      (id) => cards.find((card) => within(card).queryByText(id)) as HTMLElement,
    );
    await waitFor(() =>
      expect(within(broken).getByText("channel.accountTag.unreachable")).toBeInTheDocument(),
    );
    expect(within(broken).getByTestId("account-fix")).toBeInTheDocument();
    expect(within(healthy).getByText("channel.accountTag.ok")).toBeInTheDocument();
    expect(within(healthy).queryByTestId("account-fix")).toBeNull();
  });

  // 稿 11-06 推翻了 0.4.4 「默认隐藏手机入口」的约定：Beta 关着也显示手机卡，底部直接给「开启手机端」。
  it("Beta 关着也显示手机卡和「开启手机端」；打开后显示配对入口", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    const { unmount } = render(<RemoteControlPage />);
    await screen.findByText("channel.providerName.telegram");
    await waitFor(() => expect(mocks.getMobileStatus).toHaveBeenCalled());
    expect(await screen.findByText("channel.mobile.title")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "channel.mobileCard.enableBeta" }),
    ).toBeInTheDocument();
    unmount();

    mocks.getMobileStatus.mockResolvedValue({ ...MOBILE_STATUS, beta_enabled: true });
    render(<RemoteControlPage />);
    expect(await screen.findByText("channel.mobile.title")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "channel.mobileCard.pair" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "channel.mobileCard.enableBeta" })).toBeNull();
  });

  it("配置读完之前先出页头和账号骨架，不整页转圈", async () => {
    let resolve: (value: unknown) => void = () => {};
    mocks.getConfig.mockReturnValue(new Promise((done) => (resolve = done)));
    render(<RemoteControlPage />);

    expect(screen.getByText("channel.remoteControl.title")).toBeInTheDocument();
    expect(screen.getAllByTestId("card-skeleton")).toHaveLength(3);

    resolve({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    expect(await screen.findByText("channel.providerName.telegram")).toBeInTheDocument();
    expect(screen.queryByTestId("card-skeleton")).toBeNull();
  });

  it("没有账号时只展示首次创建空状态", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: false, accounts: [] });
    render(<RemoteControlPage />);

    const start = await screen.findByRole("button", {
      name: "channel.remoteControl.start",
    });
    expect(screen.queryByRole("button", { name: "channel.remoteControl.add" })).toBeNull();
    // 首次进入（Q391）：大号添加入口是「接入 IM」那张卡，全屏唯一的实心主色按钮；「配对手机」是次按钮。
    expect(start.className).toBe(catalog.ACTION_BTN_PRIMARY_CLASS);
    const pair = screen.getByRole("button", { name: "channel.mobileCard.pair" });
    expect(pair.className).toBe(catalog.ACTION_BTN_CLASS);
    expect(document.querySelectorAll(".bg-brand")).toHaveLength(1);
    expect(screen.getByTestId("rc-empty-mobile").innerHTML).not.toContain("brand-soft");

    fireEvent.click(start);
    expect(screen.getByRole("dialog")).toHaveTextContent("wizard");
  });

  it("每个账号一张卡，卡面不出现全局运行状态", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    render(<RemoteControlPage />);

    await waitFor(() => {
      expect(screen.getByText("channel.providerName.telegram")).toBeTruthy();
    });
    const add = screen.getByRole("button", { name: "channel.remoteControl.add" });
    expect(add.className).toContain(PAGE_PRIMARY_BUTTON_CLASS);
    // 有渠道时网格里不再放「添加渠道」卡（Q391），只留页头这一个入口；统计条并进筛选行（Q390）。
    expect(screen.queryByText("channel.card.addChannel")).toBeNull();
    expect(screen.queryByTestId("rc-overview")).toBeNull();
    expect(screen.getByTestId("rc-toolbar")).toBeInTheDocument();
    // 启动/停止/状态是进程级的，只属于设置页；出现在这里就意味着按账号显示全局状态。
    expect(screen.queryByRole("button", { name: "channel.start" })).toBeNull();
    expect(screen.queryByRole("button", { name: "channel.stop" })).toBeNull();
    expect(screen.queryByText("channel.status")).toBeNull();
  });
});
