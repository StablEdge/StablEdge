import { describe, expect, it } from "vitest";
import {
  CHANNEL_CATALOG,
  chatScope,
  chatScopeKey,
  sessionsTitleKey,
  supportsGroupChat,
  type ChannelKind,
} from "./channelCatalog";

const EXPECTED_GROUP_CHAT: Record<ChannelKind, boolean> = {
  telegram: true,
  lark: true,
  dingtalk: true,
  slack: true,
  wechat: false,
  discord: true,
  qq: true,
  wecom: true,
  webhook: false,
};

describe("channelCatalog.groupChat", () => {
  it("每个渠道的「支持群」取值被锁住", () => {
    const actual = Object.fromEntries(CHANNEL_CATALOG.map((e) => [e.kind, e.groupChat]));
    expect(actual).toEqual(EXPECTED_GROUP_CHAT);
  });

  it("supportsGroupChat 按 provider 读字段，未知 provider 视为支持", () => {
    expect(supportsGroupChat("wechat")).toBe(false);
    expect(supportsGroupChat("webhook")).toBe(false);
    expect(supportsGroupChat("lark")).toBe(true);
    expect(supportsGroupChat("unknown-provider")).toBe(true);
  });
});

describe("chatScope", () => {
  const byKind = (kind: ChannelKind) => CHANNEL_CATALOG.find((e) => e.kind === kind);

  it("群和私聊 / 只能一对一 / 只发不收 按能力字段推出", () => {
    expect(chatScope(byKind("lark"))).toBe("group");
    expect(chatScope(byKind("wechat"))).toBe("dmOnly");
    expect(chatScope(byKind("webhook"))).toBe("sendOnly");
    expect(chatScope(undefined)).toBe("group");
    expect(chatScopeKey(byKind("wechat"))).toBe("channel.chatScope.dmOnly");
  });

  it("一对一账号的会话标题改为「和谁对话」，其余不变", () => {
    expect(sessionsTitleKey(byKind("wechat"))).toBe("channel.chatScope.dmSessionsTitle");
    expect(sessionsTitleKey(byKind("lark"))).toBe("channel.remoteControl.sessionsTitle");
  });
});
