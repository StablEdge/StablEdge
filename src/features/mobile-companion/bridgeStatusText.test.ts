import { beforeAll, describe, expect, it } from "vitest";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { phoneStatusText } from "./bridgeStatusText";
import { summarizeConversation } from "./snapshot";

const thread: Thread = { id: "t1", title: "T", createdAt: 0, updatedAt: 1 };
const toolCall: ChatSegment = {
  id: "s1",
  threadId: "t1",
  turnId: "turn",
  seqNo: 1,
  createdAt: 1,
  role: "assistant",
  segType: "tool_call",
  toolName: "terminal",
  content: "{}",
};

const nowOf = (statusText: string | null) =>
  summarizeConversation({
    thread,
    segments: [toolCall],
    streaming: true,
    statusText,
    failed: false,
  }).now;

describe("phone status text (uninitialized i18n)", () => {
  it("never sends a raw @i18n reference", () => {
    expect(phoneStatusText("@i18n:status.thinking")).toBe("");
    expect(nowOf("@i18n:status.thinking")).toBe("terminal");
    expect(nowOf("正在读取文件")).toBe("正在读取文件");
  });
});

describe("phone status text (zh-CN)", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("translates the status like the desktop status bar", () => {
    expect(nowOf("@i18n:status.thinking")).toBe("思考中…");
    expect(nowOf("@i18n:status.llmRetry:2:5")).toBe("模型服务暂时繁忙，正在自动重试（2/5）");
  });

  it("unknown keys fall back to thinking, plain text is kept", () => {
    expect(nowOf("@i18n:status.noSuchKey")).toBe("思考中…");
    expect(nowOf("  编译中\n  ")).toBe("编译中");
    for (const status of ["@i18n:", "@i18n:status.thinking:1", "@i18n:x.y.z"]) {
      expect(nowOf(status).startsWith("@i18n:")).toBe(false);
    }
  });
});
