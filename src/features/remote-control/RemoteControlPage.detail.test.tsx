import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../../api/mobile", () => ({ getMobileStatus: mocks.getMobileStatus }));
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn().mockResolvedValue(() => {}),
}));
vi.mock("./RemoteControlSetupWizard", () => ({
  RemoteControlSetupWizard: () => <div role="dialog">wizard</div>,
}));
vi.mock("./WechatReauthDialog", () => ({
  WechatReauthDialog: () => <div role="dialog">reauth</div>,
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
import { requestRemoteControlPage } from "./remoteControlPageRequestStore";
import {
  TELEGRAM_ACCOUNT,
  WECHAT_ACCOUNT,
  resetRemoteControlPageMocks,
} from "./remoteControlPageTestHarness";

// 账号详情与卡片上的提示条；一级页、卡片与网格见 RemoteControlPage.test.tsx。
describe("RemoteControlPage", () => {
  beforeEach(() => resetRemoteControlPageMocks(mocks));

  it("点开卡片能看到账号标识与已放行会话，但看不到凭据内容", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.telegram/ });
    fireEvent.click(card);

    const detail = within(screen.getByRole("dialog"));
    // 详情是四个页签的模态窗，默认落在「连接与凭据」。
    expect(detail.getByRole("tab", { name: "channel.detail.tab.conn" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // 账号 ID 不再单独占一个「名称」框，收在凭据栏的灰色小字里（F3）。
    expect(detail.queryByLabelText("channel.accountId")).toBeNull();
    expect(detail.getByLabelText("channel.remoteControl.rawIds")).toHaveTextContent("mobile-bot");
    // 凭据只报告存在性：明文回读通道不存在，详情页也不该假装能显示。
    expect(detail.getByText("channel.secretPresent")).toBeTruthy();
    expect(detail.getByLabelText("channel.secret")).toHaveAttribute("type", "password");
    // 会话在「谁能对话」页签。
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.peers" }));
    expect(detail.getByText("channel:abcdef")).toBeTruthy();
    // 会话可以绑到普通项目或联调组：两者在 workspace 表里是同一种东西。
    const binding = detail.getByLabelText("channel.remoteControl.bindProject");
    expect(binding).toHaveTextContent("channel.remoteControl.projectNone");
    fireEvent.click(binding);
    fireEvent.click(
      await screen.findByRole("option", {
        name: "联调组 · channel.remoteControl.projectComposite",
      }),
    );
    expect(mocks.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts: [
          expect.objectContaining({
            outbound_peer_allowlist: [{ peer_id: "channel:abcdef", workspace_uuid: "ws-2" }],
          }),
        ],
      }),
    );
  });

  it("会话可以起备注，且只在编辑结束时写一次配置", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.telegram/ });
    fireEvent.click(card);

    const detail = within(screen.getByRole("dialog"));
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.peers" }));
    const name = detail.getByLabelText("channel.remoteControl.sessionName");
    expect(name).toHaveValue("");

    fireEvent.change(name, { target: { value: "  运维群  " } });
    // 每敲一个字符写一次配置盘太重，所以提交挂在失焦上。
    expect(mocks.setConfig).not.toHaveBeenCalled();

    fireEvent.blur(name);
    expect(mocks.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts: [
          expect.objectContaining({
            outbound_peer_allowlist: [
              { peer_id: "channel:abcdef", workspace_uuid: null, label: "运维群" },
            ],
          }),
        ],
      }),
    );
  });

  it("清空备注写回 null，而不是留下一个空串", async () => {
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [
        {
          ...TELEGRAM_ACCOUNT,
          outbound_peer_allowlist: [
            { peer_id: "channel:abcdef", workspace_uuid: null, label: "运维群" },
          ],
        },
      ],
    });
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.telegram/ });
    fireEvent.click(card);

    const detail = within(screen.getByRole("dialog"));
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.peers" }));
    const name = detail.getByLabelText("channel.remoteControl.sessionName");
    expect(name).toHaveValue("运维群");

    // 空白备注会被 Rust 侧的校验拒掉，所以前端得先归一成"没起名"。
    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.blur(name);
    expect(mocks.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts: [
          expect.objectContaining({
            outbound_peer_allowlist: [
              { peer_id: "channel:abcdef", workspace_uuid: null, label: null },
            ],
          }),
        ],
      }),
    );
  });

  it("发送文件默认关闭，且与权限档是两个独立开关", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.telegram/ });
    fireEvent.click(card);

    const detail = within(screen.getByRole("dialog"));
    // 发文件和权限档都在「Agent 行为」页签。
    // 没选模型的账号在这个页签上挂一个「!」角标。
    fireEvent.click(detail.getByRole("tab", { name: /channel\.detail\.tab\.agent/ }));
    expect(detail.getByRole("radiogroup", { name: "channel.permission.label" })).toBeTruthy();
    const toggle = detail.getByLabelText("channel.remoteControl.sendFilesLabel");
    // 老账号没有这个字段，读成"开"就等于给已有账号静默开了一条外流通道。
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(mocks.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts: [expect.objectContaining({ allow_send_files: true })],
      }),
    );
  });

  it("新会话默认自动通过，可改成手动；自动放行的会话标出时间", async () => {
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [
        {
          ...TELEGRAM_ACCOUNT,
          outbound_peer_allowlist: [
            { peer_id: "channel:abcdef", workspace_uuid: null },
            { peer_id: "channel:auto", auto_approved_at: 1_760_000_000_000 },
          ],
        },
      ],
    });
    render(<RemoteControlPage />);

    const card = await screen.findByRole("button", { name: /channel.providerName.telegram/ });
    fireEvent.click(card);

    const detail = within(screen.getByRole("dialog"));
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.peers" }));
    const approval = within(
      detail.getByRole("radiogroup", { name: "channel.remoteControl.peerApprovalTitle" }),
    );
    expect(
      approval.getByRole("radio", { name: /channel\.remoteControl\.peerApprovalAuto/ }),
    ).toBeChecked();
    expect(detail.getAllByText("channel.remoteControl.autoApprovedAt")).toHaveLength(1);
    fireEvent.click(
      approval.getByRole("radio", { name: /channel\.remoteControl\.peerApprovalManual/ }),
    );
    expect(mocks.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts: [expect.objectContaining({ peer_approval: "manual" })],
      }),
    );
  });

  it("只能一对一的账号：卡片标出，详情里会话叫「和谁对话」且没有手动添加群", async () => {
    const wechat = {
      provider: "wechat" as const,
      account_id: "wx-bot",
      enabled: true,
      model_key: "m",
      outbound_peer_allowlist: [],
    };
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [wechat] });
    render(<RemoteControlPage />);
    const card = await screen.findByRole("button", { name: /channel.providerName.wechat/ });
    expect(card).toHaveTextContent("channel.chatScope.dmOnly");
    fireEvent.click(card);
    const detail = within(screen.getByRole("dialog"));
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.peers" }));
    expect(detail.getByText("channel.chatScope.dmSessionsTitle")).toBeTruthy();
    expect(detail.queryByText("channel.remoteControl.sessionsTitle")).toBeNull();
    expect(detail.queryByLabelText("channel.remoteControl.addSession")).toBeNull();
  });

  it("飞书（支持群）账号保留「已放行会话」和手动添加群", async () => {
    const lark = {
      provider: "lark" as const,
      account_id: "lark-bot",
      enabled: true,
      model_key: "m",
      outbound_peer_allowlist: [],
    };
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [lark] });
    render(<RemoteControlPage />);
    const card = await screen.findByRole("button", { name: /channel.providerName.lark/ });
    expect(card).not.toHaveTextContent("channel.chatScope.dmOnly");
    fireEvent.click(card);
    const detail = within(screen.getByRole("dialog"));
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.peers" }));
    expect(detail.getByText("channel.remoteControl.sessionsTitle")).toBeTruthy();
    expect(detail.getByLabelText("channel.remoteControl.addSession")).toBeTruthy();
  });

  it("缺凭据的账号：提示条「更新凭据」打开该账号详情（v4）", async () => {
    mocks.hasSecret.mockResolvedValue(false);
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [{ ...TELEGRAM_ACCOUNT, model_key: "m" }],
    });
    render(<RemoteControlPage />);

    const fix = await screen.findByRole("button", { name: "channel.issues.actionCredential" });
    expect(screen.getByText("channel.accountTag.attention")).toBeInTheDocument();
    fireEvent.click(fix);
    const detail = within(await screen.findByRole("dialog"));
    expect(detail.getByLabelText("channel.remoteControl.rawIds")).toHaveTextContent("mobile-bot");
  });

  it("扫码登录的账号缺凭据：提示条「重新扫码」打开添加向导（v4）", async () => {
    mocks.hasSecret.mockResolvedValue(false);
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [
        {
          provider: "wechat" as const,
          account_id: "wx-bot",
          enabled: true,
          model_key: "m",
          outbound_peer_allowlist: [],
        },
      ],
    });
    render(<RemoteControlPage />);

    fireEvent.click(await screen.findByRole("button", { name: "channel.issues.actionRescan" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("reauth");
  });

  it("有待放行会话：卡片底部「去放行」打开详情并落在「谁能对话」，不算进有问题的账号（稿 11-06）", async () => {
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [{ ...TELEGRAM_ACCOUNT, model_key: "m", peer_approval: "manual" }],
    });
    mocks.getPending.mockResolvedValue([
      {
        provider: "telegram",
        account_id: "mobile-bot",
        peer_id: "dm:1",
        peer_type: "dm",
        sender_id: "u1",
        last_seen_at: 0,
        attempts: 1,
        display: "",
      },
    ]);
    render(<RemoteControlPage />);
    const fix = await screen.findByRole("button", { name: "channel.issues.actionApprove" });
    expect(screen.getByText("channel.issues.pending")).toBeInTheDocument();
    expect(screen.queryByText("channel.statusBar.attention")).toBeNull();
    // 稿里没有单独的「等你处理」列表：放行入口只在卡片底部。
    expect(screen.queryByText("pending-peers")).toBeNull();
    fireEvent.click(fix);
    const detail = within(await screen.findByRole("dialog"));
    expect(detail.getByRole("tab", { name: /channel\.detail\.tab\.peers/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(detail.getByRole("button", { name: "channel.detail.allow" })).toBeTruthy();
  });

  it("详情四个页签可以来回切，切走再切回来内容还在", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    render(<RemoteControlPage />);
    fireEvent.click(await screen.findByRole("button", { name: /channel.providerName.telegram/ }));
    const detail = within(screen.getByRole("dialog"));
    const tabs = detail.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.replace(/!$/, ""))).toEqual([
      "channel.detail.tab.conn",
      "channel.detail.tab.peers",
      "channel.detail.tab.agent",
      "channel.detail.tab.adv",
    ]);
    // 没选模型：Agent 页签带角标，提示去那里补。
    expect(tabs[2]).toHaveTextContent("!");
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.adv" }));
    expect(detail.getByText("channel.detail.dangerZone")).toBeTruthy();
    expect(detail.queryByLabelText("channel.secret")).toBeNull();
    fireEvent.click(detail.getByRole("tab", { name: "channel.detail.tab.conn" }));
    expect(detail.getByLabelText("channel.secret")).toBeTruthy();
    // 没有常驻页脚：「保存凭据」就在凭据输入框旁边。
    expect(detail.getByRole("button", { name: "channel.saveSecret" })).toBeTruthy();
  });

  it("别处请求打开某个账号时，页面挂载后直接打开它的详情", async () => {
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [TELEGRAM_ACCOUNT] });
    requestRemoteControlPage("mobile-bot");
    render(<RemoteControlPage />);
    const detail = within(await screen.findByRole("dialog"));
    expect(detail.getByLabelText("channel.remoteControl.rawIds")).toHaveTextContent("mobile-bot");
  });

  it("一对一的微信：对方原始 ID 收进凭据栏，不再挂在会话名字下面（F3）", async () => {
    const peer = "o9cq-peer@im.wechat";
    mocks.getConfig.mockResolvedValue({
      enabled: true,
      accounts: [
        {
          ...WECHAT_ACCOUNT,
          outbound_peer_allowlist: [{ peer_id: peer, label: null, workspace_uuid: null }],
        },
      ],
    });
    requestRemoteControlPage(WECHAT_ACCOUNT.account_id);
    render(<RemoteControlPage />);
    const detail = within(await screen.findByRole("dialog"));
    const ids = detail.getByLabelText("channel.remoteControl.rawIds");
    expect(ids).toHaveTextContent(WECHAT_ACCOUNT.account_id);
    expect(ids).toHaveTextContent(peer);
    expect(detail.getAllByText(new RegExp(peer))).toHaveLength(1);
  });
});
