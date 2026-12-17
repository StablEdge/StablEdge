import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAccount: vi.fn(),
  restartConnector: vi.fn(),
  writeText: vi.fn(),
  createWechatAccount: vi.fn(),
  startWechatQr: vi.fn(),
  pollWechatQr: vi.fn(),
  cancelWechatQr: vi.fn(),
  getConnectorStatus: vi.fn(),
  getAccountInboundStatus: vi.fn(),
  getPendingPeers: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));
vi.mock("../../api/channel", () => ({
  createChannelAccount: mocks.createAccount,
  restartConnector: mocks.restartConnector,
  createWechatAccount: mocks.createWechatAccount,
  startWechatQr: mocks.startWechatQr,
  pollWechatQr: mocks.pollWechatQr,
  cancelWechatQr: mocks.cancelWechatQr,
  getConnectorStatus: mocks.getConnectorStatus,
  getAccountInboundStatus: mocks.getAccountInboundStatus,
  getPendingPeers: mocks.getPendingPeers,
  approvePeer: vi.fn(),
  deleteChannelAccount: vi.fn(),
  getChannelConfig: vi.fn(),
  setChannelConfig: vi.fn(),
  setChannelSecret: vi.fn(),
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../platform/shell", () => ({ openExternal: vi.fn() }));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ models: [] }),
}));
// 真的级联选择器要拉模型目录；这里只关心向导把选中的 key 带进建号请求。
vi.mock("./ConnectionModelField", () => ({
  ConnectionModelField: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (modelKey: string) => void;
  }) => (
    <select
      aria-label="channel.model.label"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="" />
      <option value="deepseek-flash">deepseek-flash</option>
    </select>
  ),
}));

import { CHANNEL_CATALOG, OFFERED_CHANNELS, type ChannelKind } from "./channelCatalog";
import { LARK_PERMISSION_IMPORT_JSON, LARK_PERMISSION_SCOPES } from "./larkPermissions";
import { RemoteControlSetupWizard } from "./RemoteControlSetupWizard";

/** 目录里有、但不提供新建的渠道；断言由此推导，改隐藏集合不需要改测试。 */
const HIDDEN_KINDS: ChannelKind[] = CHANNEL_CATALOG.filter(
  (entry) => !OFFERED_CHANNELS.some((offered) => offered.kind === entry.kind),
).map((entry) => entry.kind);

describe("RemoteControlSetupWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: mocks.writeText },
    });
    mocks.writeText.mockResolvedValue(undefined);
    // 宿主建号后回的是落盘后的整份配置，里面就是刚建的那个账号。
    mocks.createAccount.mockImplementation(async (account: Record<string, unknown>) => ({
      enabled: true,
      accounts: [{ ...account, enabled: true }],
    }));
    mocks.restartConnector.mockResolvedValue({ state: "healthy" });
    mocks.startWechatQr.mockResolvedValue({
      session_id: "session-1",
      svg: "<svg data-testid='qr'></svg>",
    });
    mocks.pollWechatQr.mockResolvedValue({ state: "waiting", bot_id: null });
    mocks.cancelWechatQr.mockResolvedValue(undefined);
    mocks.createWechatAccount.mockResolvedValue({
      enabled: true,
      accounts: [{ provider: "wechat", account_id: "bot@im.bot", enabled: true }],
    });
    mocks.getConnectorStatus.mockResolvedValue({ state: "healthy", error_code: null });
    mocks.getAccountInboundStatus.mockResolvedValue([]);
    mocks.getPendingPeers.mockResolvedValue([]);
  });

  const fillTelegram = (view: ReturnType<typeof render>) => {
    fireEvent.click(view.getByRole("button", { name: /channel\.flow\.telegram\.name/ }));
    fireEvent.change(view.getByLabelText("channel.wizard.accountLabel.telegram"), {
      target: { value: "mobile-bot" },
    });
    fireEvent.change(view.getByLabelText("channel.wizard.secretLabel.telegram"), {
      target: { value: "bot-token" },
    });
  };

  it("原子创建账号后再启动连接器", async () => {
    const onConfigured = vi.fn();
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={onConfigured} />);
    const { getByRole, getByLabelText, findByText } = view;

    fillTelegram(view);
    // 没有模型的连接收到消息也跑不起来，所以不选模型就既不能测、也不能保存。
    expect(getByRole("button", { name: "channel.test.run" })).toBeDisabled();
    expect(getByRole("button", { name: "channel.wizard.skipTest" })).toBeDisabled();
    expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).toBeDisabled();
    fireEvent.change(getByLabelText("channel.model.label"), {
      target: { value: "deepseek-flash" },
    });
    // 没测通前「保存并继续」不可点；测通后才亮。
    expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).toBeDisabled();
    fireEvent.click(getByRole("button", { name: "channel.test.run" }));
    expect(await findByText("channel.test.ok", {}, { timeout: 4000 })).toBeTruthy();
    fireEvent.click(getByRole("button", { name: "channel.wizard.saveAndContinue" }));

    await waitFor(() => {
      expect(mocks.createAccount).toHaveBeenCalledWith(
        {
          provider: "telegram",
          account_id: "mobile-bot",
          enabled: true,
          // 一路点下一步不该把机器交出去：向导默认落在最小档。
          permission: "read-only",
          outbound_peer_allowlist: [],
          model_key: "deepseek-flash",
        },
        "bot-token",
      );
    });
    // 测试时已经带着这份配置重启过；保存时没再改，就不重启第二次。
    expect(mocks.restartConnector).toHaveBeenCalledTimes(1);
    expect(mocks.createAccount).toHaveBeenCalledTimes(1);
    expect(onConfigured).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
    expect(await findByText("channel.wizard.first.waitTitle")).toBeTruthy();
  });

  it("跳过测试也能保存：建号后重启连接器，进第一条消息", async () => {
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
    fillTelegram(view);
    fireEvent.change(view.getByLabelText("channel.model.label"), {
      target: { value: "deepseek-flash" },
    });
    fireEvent.click(view.getByRole("button", { name: "channel.wizard.skipTest" }));

    expect(await view.findByText("channel.wizard.first.waitTitle")).toBeTruthy();
    expect(mocks.createAccount).toHaveBeenCalledTimes(1);
    expect(mocks.restartConnector).toHaveBeenCalledTimes(1);
  });

  it("测试失败显示原因，「保存并继续」仍不可点", async () => {
    mocks.getAccountInboundStatus.mockResolvedValue([
      {
        provider: "telegram",
        account_id: "mobile-bot",
        error_code: "CHANNEL_PROVIDER_AUTH_FAILED",
      },
    ]);
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
    fillTelegram(view);
    fireEvent.change(view.getByLabelText("channel.model.label"), {
      target: { value: "deepseek-flash" },
    });
    fireEvent.click(view.getByRole("button", { name: "channel.test.run" }));

    expect(await view.findByText("channel.test.fail")).toBeTruthy();
    expect(view.getByRole("button", { name: "channel.wizard.saveAndContinue" })).toBeDisabled();
    expect(view.getByRole("button", { name: "channel.wizard.skipTest" })).not.toBeDisabled();
  });

  it("退回第 1 步再回来，已填的内容还在", () => {
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
    fillTelegram(view);
    fireEvent.click(view.getByRole("button", { name: "channel.wizard.back" }));
    fireEvent.click(view.getByRole("button", { name: /channel\.flow\.telegram\.name/ }));
    expect(view.getByLabelText("channel.wizard.accountLabel.telegram")).toHaveValue("mobile-bot");
  });

  it("选定的权限档跟着账号一起创建", async () => {
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
    const { getByRole, getByLabelText, findByRole } = view;

    fillTelegram(view);
    fireEvent.click(getByLabelText("channel.permission.label"));
    fireEvent.click(await findByRole("option", { name: "channel.permission.full" }));
    // 「完全操作」要再确认一次（H8）。
    fireEvent.click(getByRole("button", { name: "channel.detail.fullConfirmOk" }));
    fireEvent.change(getByLabelText("channel.model.label"), {
      target: { value: "deepseek-flash" },
    });
    fireEvent.click(getByRole("button", { name: "channel.wizard.skipTest" }));

    await waitFor(() => {
      expect(mocks.createAccount).toHaveBeenCalledWith(
        expect.objectContaining({ permission: "full" }),
        "bot-token",
      );
    });
  });

  it("摘出向导的渠道不出现在选择清单里", () => {
    const { queryByRole } = render(
      <RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />,
    );

    for (const kind of HIDDEN_KINDS) {
      expect(
        queryByRole("button", { name: new RegExp(`channel\\.flow\\.${kind}\\.name`) }),
      ).toBeNull();
    }
  });

  it("选渠道时就标明允许被动还是仅限主动", () => {
    // 拿只能推送的 Webhook 去等对面提问，接完才发现永远不会有消息进来——得在选之前说清。
    const { getByRole } = render(
      <RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />,
    );
    expect(
      getByRole("button", { name: /channel\.flow\.telegram\.name.*channel\.direction\.passive/ }),
    ).toBeTruthy();
    expect(
      getByRole("button", { name: /channel\.flow\.webhook\.name.*channel\.direction\.active/ }),
    ).toBeTruthy();
    // 微信要对方先开口才发得出去：标成"允许被动"会让人给没说过话的人排定时通知。
    expect(
      getByRole("button", { name: /channel\.flow\.wechat\.name.*channel\.direction\.replyOnly/ }),
    ).toBeTruthy();
  });

  it("官方步骤旁说明这个渠道的对话方式", () => {
    const { getByRole, getByText } = render(
      <RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />,
    );
    fireEvent.click(getByRole("button", { name: /channel\.flow\.webhook\.name/ }));
    expect(getByText("channel.direction.active")).toBeTruthy();
    expect(getByText("channel.direction.activeHint")).toBeTruthy();
  });

  it("目录里仍保留被摘掉的渠道，已接入账号才不会显示错", () => {
    // 摘出向导只该影响"能不能新建"。目录条目一并删掉的话，已接入的钉钉账号会反查不到
    // kind，卡片、详情和历史对话图标全部退化成 Webhook——那是显示错了，不是隐藏了。
    for (const kind of HIDDEN_KINDS) {
      expect(CHANNEL_CATALOG.some((entry) => entry.kind === kind)).toBe(true);
    }
  });

  it("飞书配置页提供可直接批量导入的七项权限 JSON", async () => {
    const { getByRole, getByText } = render(
      <RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />,
    );

    fireEvent.click(getByRole("button", { name: /channel\.flow\.lark\.name/ }));
    expect(getByText("channel.flow.lark.permissionImportTitle")).toBeTruthy();

    fireEvent.click(getByRole("button", { name: "channel.flow.lark.copyPermissionJson" }));
    await waitFor(() => {
      expect(mocks.writeText).toHaveBeenCalledWith(LARK_PERMISSION_IMPORT_JSON);
    });
    expect(JSON.parse(LARK_PERMISSION_IMPORT_JSON)).toEqual({
      scopes: {
        tenant: [...LARK_PERMISSION_SCOPES],
        user: [],
      },
    });
  });

  const openWechatScan = ({ pickModel = true } = {}) => {
    const view = render(<RemoteControlSetupWizard onClose={vi.fn()} onConfigured={vi.fn()} />);
    fireEvent.click(view.getByRole("button", { name: /channel\.flow\.wechat\.name/ }));
    if (pickModel) {
      fireEvent.change(view.getByLabelText("channel.model.label"), {
        target: { value: "deepseek-flash" },
      });
    }
    return view;
  };

  it("微信这一屏不要 AppKey/AppSecret，只等扫码", async () => {
    const { queryByLabelText, queryByRole, getByRole } = openWechatScan();

    await waitFor(() => expect(mocks.startWechatQr).toHaveBeenCalledTimes(1));
    // 凭据是扫码时下发的；留着表单只会让人以为还得去哪里抄一串东西。
    expect(queryByLabelText("channel.wizard.secretLabel.wechat")).toBeNull();
    expect(queryByLabelText("channel.wizard.accountLabel.wechat")).toBeNull();
    // 没扫完就不该能往下走；扫码渠道也没有「测试连接」和「跳过测试」。
    expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).toBeDisabled();
    expect(queryByRole("button", { name: "channel.test.run" })).toBeNull();
    expect(queryByRole("button", { name: "channel.wizard.skipTest" })).toBeNull();
  });

  it("扫码确认后用扫到的凭据建号，不再传任何前端输入", async () => {
    mocks.pollWechatQr.mockResolvedValue({ state: "confirmed", bot_id: "bot@im.bot" });
    const { getByRole, findByText } = openWechatScan();

    await waitFor(() =>
      expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).not.toBeDisabled(),
    );
    fireEvent.click(getByRole("button", { name: "channel.wizard.saveAndContinue" }));
    // 建好后进第 3 步，等扫码这个号收到第一条消息。
    expect(await findByText("channel.wizard.first.waitTitle")).toBeTruthy();

    await waitFor(() =>
      expect(mocks.createWechatAccount).toHaveBeenCalledWith("read-only", "deepseek-flash"),
    );
    expect(mocks.createAccount).not.toHaveBeenCalled();
    expect(mocks.restartConnector).toHaveBeenCalledTimes(1);
  });

  it("扫码确认了但没选模型，仍不能往下走", async () => {
    mocks.pollWechatQr.mockResolvedValue({ state: "confirmed", bot_id: "bot@im.bot" });
    const { getByRole } = openWechatScan({ pickModel: false });

    await waitFor(() => expect(mocks.pollWechatQr).toHaveBeenCalled());
    expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).toBeDisabled();
  });

  it("确认之后进下一步不会把凭据取消掉", async () => {
    mocks.pollWechatQr.mockResolvedValue({ state: "confirmed", bot_id: "bot@im.bot" });
    const { getByRole, findByText } = openWechatScan();

    await waitFor(() =>
      expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).not.toBeDisabled(),
    );
    // 进下一步会让扫码那一屏卸载。凭据此刻正等着建号，跟着卸载一起取消掉的话，用户看到的
    // 是"扫码成功，保存时说没有已确认的登录"。
    fireEvent.click(getByRole("button", { name: "channel.wizard.saveAndContinue" }));
    await findByText("channel.wizard.first.waitTitle");

    expect(mocks.cancelWechatQr).not.toHaveBeenCalled();
  });

  it("退回扫码那一屏会重新取码", async () => {
    mocks.pollWechatQr.mockResolvedValue({ state: "confirmed", bot_id: "bot@im.bot" });
    const { getByRole } = openWechatScan();

    await waitFor(() =>
      expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).not.toBeDisabled(),
    );
    // 新取的码从"等待扫码"起步。仍让它立刻又确认一次的话，下面断言到的就只是"重新取码"与
    // "又一次确认"之间的一个竞态窗口——两次运行会给出两个结果。
    mocks.pollWechatQr.mockResolvedValue({ state: "waiting", bot_id: null });
    fireEvent.click(getByRole("button", { name: "channel.wizard.back" }));
    fireEvent.click(getByRole("button", { name: /channel\.flow\.wechat\.name/ }));

    // 退回来必须重新取码：沿用旧 bot id 会让"下一步"亮着，而那张码用户早已扫过。新的一次
    // 取码在宿主那边顶掉旧会话，所以这里不需要也不该再补一次取消。
    await waitFor(() => expect(mocks.startWechatQr).toHaveBeenCalledTimes(2));
    expect(getByRole("button", { name: "channel.wizard.saveAndContinue" })).toBeDisabled();
  });

  it("配对码提交后跟着下一轮轮询一起发出去", async () => {
    mocks.pollWechatQr.mockResolvedValue({ state: "need_verify_code", bot_id: null });
    const { getByLabelText, getByRole } = openWechatScan();

    await waitFor(() => expect(getByLabelText("channel.flow.wechat.verifyCodeLabel")).toBeTruthy());
    fireEvent.change(getByLabelText("channel.flow.wechat.verifyCodeLabel"), {
      target: { value: "1234" },
    });
    fireEvent.click(getByRole("button", { name: "channel.flow.wechat.submitVerifyCode" }));

    // 配对码不是自己发一个请求，而是搭下一轮轮询的车走——两个请求同时在飞会让服务端把同一
    // 个码判两次。
    await waitFor(() => expect(mocks.pollWechatQr).toHaveBeenCalledWith("session-1", "1234"), {
      timeout: 3000,
    });
  });
});
