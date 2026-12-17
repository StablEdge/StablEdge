import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const segs = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ ensureThreadHydrated: async () => undefined }) },
}));
vi.mock("./bridgeView", () => ({
  findThread: (id: string) => (id === "t1" ? { id } : undefined),
  segmentsOf: () => segs.list,
}));

import {
  clearViewing,
  clipUtf8,
  deltaTargets,
  handleThinking,
  resetThinkingForTest,
  setViewing,
  takeTailHeld,
  thinkingTail,
} from "./bridgeThinking";
import { messageWindow, thinkingByMessage, type MobileConversation } from "./snapshot";

const seg = (id: string, segType: string, content: string) =>
  ({ id, segType, content, role: segType === "user" ? "user" : "assistant" }) as ChatSegment;

const conversation = (tail = false): MobileConversation =>
  ({ id: "t1", phase: tail ? { kind: "thinking" } : { kind: "writing" } }) as MobileConversation;

beforeEach(() => {
  resetThinkingForTest();
  segs.list = [];
});

describe("thinking per message", () => {
  it("joins streamed chunks and separates thoughts split by tools", () => {
    const list = [
      seg("u1", "user", "hi"),
      seg("k1", "thinking", "先看"),
      seg("k2", "thinking", "目录"),
      seg("c1", "tool_call", "{}"),
      seg("b1", "thinking_blocks", "[]"),
      seg("k3", "thinking", "再改"),
      seg("a1", "assistant_final", "好了"),
      seg("u2", "user", "again"),
      seg("a2", "assistant_final", "ok"),
    ];
    expect(thinkingByMessage(list).get("a1")).toBe("先看目录\n\n再改");
    const { messages } = messageWindow(list);
    expect(messages.find((m) => m.id === "a1")?.thinking).toEqual({ chars: 8 });
    expect(messages.find((m) => m.id === "a2")?.thinking).toBeNull();
    expect(messages.find((m) => m.id === "u1")).not.toHaveProperty("thinking");
  });

  it("serves the full text clipped by UTF-8 bytes", async () => {
    segs.list = [seg("k1", "thinking", "想".repeat(6000)), seg("a1", "assistant_final", "x")];
    const ack = await handleThinking({ conversation_id: "t1", message_id: "a1" });
    expect(ack.ok).toBe(true);
    const body = (ack as unknown as { body: { text: string; truncated: boolean } }).body;
    expect(body.truncated).toBe(true);
    expect(new TextEncoder().encode(body.text).length).toBeLessThanOrEqual(16 * 1024);
    expect(body.text.length).toBe(Math.floor((16 * 1024) / 3));
    expect(await handleThinking({ conversation_id: "t1", message_id: "nope" })).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(clipUtf8("abc", 10)).toEqual({ text: "abc", truncated: false });
  });
});

describe("phase tail", () => {
  it("takes the trailing thought only", () => {
    expect(thinkingTail([seg("k", "thinking", "**a**"), seg("c", "tool_call", "")])).toBeNull();
    expect(thinkingTail([seg("k1", "thinking", "## 标题\n"), seg("k2", "thinking", "x")])).toBe(
      "标题\nx",
    );
    expect([...(thinkingTail([seg("k", "thinking", "字".repeat(500))]) ?? "")].length).toBe(300);
  });

  it("only watchers get the tail, throttled to once a second", () => {
    segs.list = [seg("k", "thinking", "one")];
    const online = new Set(["p1", "p2"]);
    expect(deltaTargets(conversation(true), true, online, 0)).toEqual([
      { deviceId: null, conversation: conversation(true) },
    ]);
    setViewing("p1", "t1");
    const first = deltaTargets(conversation(true), true, online, 1000);
    expect(first).toEqual([
      { deviceId: "p2", conversation: conversation(true) },
      { deviceId: "p1", conversation: { id: "t1", phase: { kind: "thinking", tail: "one" } } },
    ]);
    segs.list = [seg("k", "thinking", "one two")];
    expect(deltaTargets(conversation(true), false, online, 1500)).toEqual([]);
    expect(takeTailHeld()).toBe(true);
    expect(deltaTargets(conversation(true), false, online, 2100)).toEqual([
      { deviceId: "p1", conversation: { id: "t1", phase: { kind: "thinking", tail: "one two" } } },
    ]);
    expect(deltaTargets(conversation(false), true, online, 2200)).toEqual([
      { deviceId: "p2", conversation: conversation(false) },
      { deviceId: "p1", conversation: conversation(false) },
    ]);
    clearViewing("p1", "other");
    expect(deltaTargets(conversation(true), true, online, 4000)).toHaveLength(2);
    clearViewing("p1", "t1");
    expect(deltaTargets(conversation(true), true, online, 5000)).toEqual([
      { deviceId: null, conversation: conversation(true) },
    ]);
  });
});
