import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

vi.mock("./bridgeView", () => ({
  isBusy: () => true,
  findThread: () => undefined,
  segmentsOf: () => [],
}));
vi.mock("../../stores/chatStore", () => ({ useChatStore: { getState: () => ({}) } }));

import { appendFor, rememberWindow, resetAppendForTest } from "./bridgeAppend";
import { resetThinkingForTest, setViewing } from "./bridgeThinking";
import { splitMessage } from "./messageAttachments";
import { messageWindow } from "./snapshot";

const SPEC =
  '{"v":1,"type":"bar","columns":["季度","营收"],"rows":[["Q1",1]],"x":"季度","y":"营收"}';
const seg = (id: string, segType: string, content: string) =>
  ({ id, segType, content, role: segType === "user" ? "user" : "assistant" }) as ChatSegment;

describe("手机端收到图表块时降级为表格", () => {
  beforeEach(() => {
    resetAppendForTest();
    resetThinkingForTest();
    setViewing("p1", "t1");
  });

  it("整窗：Agent 回复里的图表块换成 Markdown 表格，用户消息照旧摘附件", () => {
    const reply = `结论：\n\`\`\`stabledge-chart\n${SPEC}\n\`\`\``;
    const [message] = messageWindow([seg("a1", "assistant_final", reply)]).messages;
    expect(message.text).toBe("结论：\n| 季度 | 营收 |\n| --- | --- |\n| Q1 | 1 |");
    expect(splitMessage(" <file:f|a.png|/p/a.png> ", true).text).toBe("<file:0>");
  });

  it("增量：未闭合时按前缀增量发，闭合后改推整窗", () => {
    const head = "结论：\n```stabledge-chart\n{";
    const segments = [seg("a1", "assistant_final", head)];
    rememberWindow("t1", messageWindow(segments).messages);
    segments[0] = seg("a1", "assistant_final", `${head}"v":1`);
    expect(appendFor("t1", segments)).toMatchObject({ text: '"v":1' });
    segments[0] = seg("a1", "assistant_final", `结论：\n\`\`\`stabledge-chart\n${SPEC}\n\`\`\``);
    expect(appendFor("t1", segments)).toBeNull();
  });
});
