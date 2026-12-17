/**
 * 卡片上的异常文案用真实 zh-CN 词条：顶部横幅去掉以后，「错误码翻成人话、原码不上界面」
 * 这条（原先由 `ChannelErrorNotice` 的测试覆盖）要在卡片上继续成立。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ConnectorAccountConfig } from "../../generated/commands";
import { healthOf, type AccountHealth } from "./accountHealth";
import { accountInboundKey } from "./useAccountInboundMissing";
import { RemoteControlAccountCard } from "./RemoteControlAccountCard";

const WECHAT = {
  provider: "wechat",
  account_id: "wx-bot",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
} as unknown as ConnectorAccountConfig;

const WECOM = {
  provider: "wecom",
  account_id: "wecom-bot",
  enabled: true,
  model_key: "m",
  outbound_peer_allowlist: [],
} as unknown as ConnectorAccountConfig;

const WECOM_SUPERSEDED = "CHANNEL_PROVIDER_WECOM_SUPERSEDED";

const STALE: AccountHealth = {
  tag: "expired",
  problem: "expired",
  code: "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE",
  action: "rescan",
  pending: 0,
  retry: false,
};

describe("RemoteControlAccountCard", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("token 过期：右上「登录失效」，底部不重复原因、不带底色框，只给「重新扫码」（F1）", () => {
    const onAction = vi.fn();
    const onRetry = vi.fn();
    const onOpen = vi.fn();
    render(
      <RemoteControlAccountCard
        account={WECHAT}
        health={STALE}
        onOpen={onOpen}
        onAction={onAction}
        onRetry={onRetry}
      />,
    );
    const card = screen.getByRole("button", { name: /微信/ });
    expect(within(card).getByText("登录失效")).toBeInTheDocument();
    expect(within(card).queryByText("正常")).toBeNull();
    expect(within(card).queryByText("连不上")).toBeNull();
    const fix = within(card).getByTestId("account-fix");
    expect(fix).not.toHaveTextContent("微信登录已失效");
    expect(fix.className).not.toMatch(/\bbg-/);
    expect(card).not.toHaveTextContent("CHANNEL_PROVIDER_WECHAT_TOKEN_STALE");
    expect(within(fix).getAllByRole("button")).toHaveLength(1);
    expect(within(fix).queryByRole("button", { name: "立即重试" })).toBeNull();
    fireEvent.click(within(fix).getByRole("button", { name: "重新扫码" }));
    expect(onAction).toHaveBeenCalledWith("rescan");
    expect(onRetry).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    // 稿 11-06：「…」菜单一直在（打开详情、测试、停用、删除…），但失效时「重新扫码」已经在
    // 卡面上，菜单里不再重复一个。
    fireEvent.click(within(card).getByRole("button", { name: "更多操作" }));
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(screen.queryByRole("menuitem", { name: "重新扫码" })).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("企微被顶下线（账本里记了 SUPERSEDED）：不是「正常」，提示条说被顶下线、要重新登录", () => {
    // 从宿主账本的码起算（连接器带账号上报，T-0452），整进程状态是 healthy：不靠投影兜底。
    const health = healthOf(WECOM, {
      config: { enabled: true, accounts: [WECOM] } as never,
      secretPresence: { "wecom-bot": true },
      accountCodes: new Map([[accountInboundKey("wecom", "wecom-bot"), WECOM_SUPERSEDED]]),
      connector: null,
    });
    expect(health).toMatchObject({ tag: "unreachable", code: WECOM_SUPERSEDED, retry: true });
    const onRetry = vi.fn();
    render(
      <RemoteControlAccountCard
        account={WECOM}
        health={health}
        onOpen={vi.fn()}
        onAction={vi.fn()}
        onRetry={onRetry}
      />,
    );
    const card = screen.getByRole("button", { name: /企业微信/ });
    expect(within(card).getByText("连不上")).toBeInTheDocument();
    expect(within(card).queryByText("正常")).toBeNull();
    const fix = within(card).getByTestId("account-fix");
    expect(fix).toHaveTextContent("顶下线");
    expect(fix).toHaveTextContent("重新登录");
    expect(card).not.toHaveTextContent(WECOM_SUPERSEDED);
    // 重新登录 = 停掉另一处后重启连接器：卡面上就有「立即重试」。
    fireEvent.click(within(fix).getByRole("button", { name: "立即重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("正在启动：右上「连接中」，没有提示条", () => {
    render(
      <RemoteControlAccountCard
        account={WECHAT}
        health={{
          ...STALE,
          tag: "connecting",
          problem: null,
          code: null,
          action: null,
          retry: false,
        }}
        onOpen={vi.fn()}
        onAction={vi.fn()}
      />,
    );
    expect(screen.getByText("连接中")).toBeInTheDocument();
    expect(screen.queryByTestId("account-fix")).toBeNull();
  });
});
