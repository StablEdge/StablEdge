import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getConfig: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../../api/channel", () => ({ getChannelConfig: mocks.getConfig }));

import { ConfigFieldsRemote } from "./ConfigFieldsRemote";

const ACCOUNT = {
  provider: "telegram" as const,
  account_id: "mobile-bot",
  enabled: true,
  outbound_peer_allowlist: [
    { peer_id: "channel:abcdef", workspace_uuid: null, label: "运维群" },
    { peer_id: "channel:zzz", workspace_uuid: null },
  ],
};

const CONFIG = { provider: "telegram", accountId: "mobile-bot", peerId: "channel:abcdef" };

describe("ConfigFieldsRemote", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [ACCOUNT] });
  });

  it("起过名的会话显示备注，没起名的退回 peer_id", async () => {
    render(<ConfigFieldsRemote config={CONFIG} onChange={vi.fn()} />);

    // 备注是选会话时唯一能认出对方的信息，peer_id 只是不透明串。
    const labelled = await screen.findByRole("option", { name: "运维群" });
    expect(labelled).toHaveValue("channel:abcdef");
    expect(await screen.findByRole("option", { name: "channel:zzz" })).toBeInTheDocument();
  });

  it("选中的会话仍露出原始 ID，避免同名备注无从分辨", async () => {
    render(<ConfigFieldsRemote config={CONFIG} onChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("channel:abcdef")).toBeInTheDocument();
    });
  });

  it("已选会话被移出放行名单时给出提示", async () => {
    render(
      <ConfigFieldsRemote config={{ ...CONFIG, peerId: "channel:gone" }} onChange={vi.fn()} />,
    );

    // 不提示的话，用户只会在任务真正跑起来时撞到投递被拒。
    expect(await screen.findByText("form.remotePeerMissing")).toBeInTheDocument();
  });

  it("会话仍在名单里时不误报失效", async () => {
    render(<ConfigFieldsRemote config={CONFIG} onChange={vi.fn()} />);

    await screen.findByRole("option", { name: "运维群" });
    expect(screen.queryByText("form.remotePeerMissing")).not.toBeInTheDocument();
  });

  it("微信这类需先对话的账号不进下拉，并说明为什么少了", async () => {
    const wechat = { ...ACCOUNT, provider: "wechat" as const, account_id: "wx-bot" };
    mocks.getConfig.mockResolvedValue({ enabled: true, accounts: [ACCOUNT, wechat] });
    render(<ConfigFieldsRemote config={{}} onChange={vi.fn()} />);

    expect(await screen.findByText("form.remoteReplyOnlyHidden")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "telegram · mobile-bot" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "wechat · wx-bot" })).not.toBeInTheDocument();
  });

  it("早先存下的微信账号给出会投送失败的警告", async () => {
    render(
      <ConfigFieldsRemote
        config={{ provider: "wechat", accountId: "wx-bot", peerId: "u1" }}
        onChange={vi.fn()}
      />,
    );

    expect(await screen.findByText("form.remoteReplyOnlySelected")).toBeInTheDocument();
  });
});
