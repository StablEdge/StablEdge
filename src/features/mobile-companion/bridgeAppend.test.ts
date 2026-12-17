import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const busy = vi.hoisted(() => ({ value: true }));
vi.mock("./bridgeView", () => ({
  isBusy: () => busy.value,
  findThread: () => undefined,
  segmentsOf: () => [],
}));
vi.mock("../../stores/chatStore", () => ({ useChatStore: { getState: () => ({}) } }));

import {
  appendFor,
  rememberWhenDelivered,
  rememberWindow,
  resetAppendForTest,
  runEnded,
} from "./bridgeAppend";
import { resetThinkingForTest, setViewing } from "./bridgeThinking";
import { messageWindow } from "./snapshot";

const seg = (id: string, segType: string, content: string) =>
  ({ id, segType, content, role: segType === "user" ? "user" : "assistant" }) as ChatSegment;

let segments: ChatSegment[];

beforeEach(() => {
  busy.value = true;
  resetAppendForTest();
  resetThinkingForTest();
  setViewing("p1", "t1");
  segments = [seg("u1", "user", "hi"), seg("a1", "assistant_final", "你好😀")];
  rememberWindow("t1", messageWindow(segments).messages);
});

describe("conversation.append", () => {
  it("sends only the new tail, counting code points", () => {
    segments[1] = seg("a1", "assistant_final", "你好😀，世界");
    expect(appendFor("t1", segments)).toEqual({ message_id: "a1", from: 3, text: "，世界" });
    segments[1] = seg("a1", "assistant_final", "你好😀，世界！");
    expect(appendFor("t1", segments)).toEqual({ message_id: "a1", from: 6, text: "！" });
    expect(appendFor("t1", segments)).toBeNull();
  });

  it("falls back to the full window when it cannot append", () => {
    segments[1] = seg("a1", "assistant_final", "改写了");
    expect(appendFor("t1", segments)).toBeNull();
    segments.push(seg("u2", "user", "again"));
    expect(appendFor("t1", segments)).toBeNull();
    segments = [seg("a1", "assistant_final", "你好😀" + "x".repeat(5000))];
    expect(appendFor("t1", segments)).toBeNull();
  });

  it("needs a running conversation that a phone is viewing", () => {
    segments[1] = seg("a1", "assistant_final", "你好😀 more");
    resetThinkingForTest();
    expect(appendFor("t1", segments)).toBeNull();
    setViewing("p1", "t1");
    busy.value = false;
    expect(appendFor("t1", segments)).toBeNull();
  });

  // 12-09：整轮帧被宿主拒了还记成已发，之后的增量以手机没收到的消息为基准。
  it("bases appends only on a window the phone actually received", async () => {
    const window = messageWindow(segments).messages;
    segments[1] = seg("a1", "assistant_final", "你好😀，世界");
    rememberWhenDelivered("t1", window, [Promise.resolve(0)]);
    await Promise.resolve();
    expect(appendFor("t1", segments)).toBeNull();
    rememberWhenDelivered("t1", window, [Promise.resolve(1)]);
    expect(appendFor("t1", segments)).toBeNull(); // 还在路上
    await Promise.resolve();
    await Promise.resolve();
    expect(appendFor("t1", segments)).toEqual({ message_id: "a1", from: 3, text: "，世界" });
  });

  it("reports a run that just ended once", () => {
    expect(runEnded("t1")).toBe(false);
    busy.value = false;
    expect(runEnded("t1")).toBe(true);
    expect(runEnded("t1")).toBe(false);
  });
});
