import { describe, expect, it } from "vitest";
import { channelKindFromThreadId } from "./channelThreadId";

describe("channelKindFromThreadId", () => {
  it("reads the provider back out of a channel thread id", () => {
    // 形状真源：宿主 `channel::runner::thread_prefix` 写的是 `channel-<provider>-<摘要>`。
    expect(channelKindFromThreadId("channel-lark-abc123")).toBe("lark");
    expect(channelKindFromThreadId("channel-telegram-abc123")).toBe("telegram");
    expect(channelKindFromThreadId("channel-dingtalk-abc123")).toBe("dingtalk");
    expect(channelKindFromThreadId("channel-webhook-abc123")).toBe("webhook");
    expect(channelKindFromThreadId("channel-qq-abc123")).toBe("qq");
  });

  it("keeps recognising the provider after the session starts new conversations", () => {
    // 同一会话下的第 N 条对话是 `<基名>--<毫秒>-<随机>`，图标不能因此消失。
    expect(channelKindFromThreadId("channel-lark-abc123--1700000000000-9f2c1d4e")).toBe("lark");
  });

  it("returns null for desktop threads and unknown providers", () => {
    expect(channelKindFromThreadId("thread-1700000000000")).toBeNull();
    expect(channelKindFromThreadId("channel-someday-abc123")).toBeNull();
    // 只有 `channel-` 前缀不够：后面必须跟得上已知 provider，否则宁可不画图标。
    expect(channelKindFromThreadId("channel-")).toBeNull();
    expect(channelKindFromThreadId("")).toBeNull();
  });
});
