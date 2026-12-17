import { describe, expect, it, vi } from "vitest";
import type { ChannelConfig, ConnectorAccountConfig } from "../../../generated/commands";

const mocks = vi.hoisted(() => ({ getChannelConfig: vi.fn() }));
vi.mock("../../../api/channel", () => ({ getChannelConfig: mocks.getChannelConfig }));

const { loadIngressAccounts, PROACTIVE_SEND, usableIngressAccounts } =
  await import("./ingressAccounts");

const account = (provider: string, accountId: string, enabled = true) =>
  ({ provider, account_id: accountId, enabled }) as ConnectorAccountConfig;

const CONFIG: ChannelConfig = {
  enabled: true,
  accounts: [account("telegram", "t1"), account("wechat", "w1"), account("lark", "l1", false)],
};

describe("usableIngressAccounts", () => {
  it("总开关关着时一个账号都不给", () => {
    expect(usableIngressAccounts({ ...CONFIG, enabled: false }, PROACTIVE_SEND)).toEqual({
      accounts: [],
      hiddenReplyOnly: false,
    });
    expect(usableIngressAccounts({ accounts: CONFIG.accounts }, PROACTIVE_SEND).accounts).toEqual(
      [],
    );
    expect(usableIngressAccounts(null, PROACTIVE_SEND).accounts).toEqual([]);
  });

  it("主动发送口径去掉停用账号与需先对话的渠道，并标出被隐藏的", () => {
    const result = usableIngressAccounts(CONFIG, PROACTIVE_SEND);
    expect(result.accounts.map((a) => a.account_id)).toEqual(["t1"]);
    expect(result.hiddenReplyOnly).toBe(true);
  });

  it("不限主动发送时保留需先对话的渠道", () => {
    const result = usableIngressAccounts(CONFIG, { proactiveSendOnly: false });
    expect(result.accounts.map((a) => a.account_id)).toEqual(["t1", "w1"]);
    expect(result.hiddenReplyOnly).toBe(false);
  });
});

describe("loadIngressAccounts", () => {
  it("读配置失败给空列表", async () => {
    mocks.getChannelConfig.mockRejectedValue(new Error("offline"));
    expect((await loadIngressAccounts(PROACTIVE_SEND)).accounts).toEqual([]);
  });
});
