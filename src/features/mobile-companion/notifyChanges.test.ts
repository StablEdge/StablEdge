import { describe, expect, it } from "vitest";
import type { ChatState } from "../../stores/chatState";
import { createSegment } from "../../stores/renderTurnsSegments";
import { cardVersion, inheritStreamFacts } from "../../stores/segmentFacts";
import { NotifyChanges } from "./notifyChanges";

function fixture() {
  return {
    threads: [{ id: "a" }, { id: "b" }],
    segmentsByThread: { a: [createSegment("a", "t", 1, "assistant", "thinking", "")], b: [] },
    renderPagesByThread: {},
    streamingByThread: { b: { streamId: "live" } },
    errorNoticeByThread: {},
  } as unknown as ChatState;
}

const baseline = (chat: ChatState) => {
  const queue = new NotifyChanges();
  queue.index(chat.threads);
  queue.clear();
  return queue;
};

describe("手机推送变更集", () => {
  it("文本和左栏切换不重查卡片；合并撤回、停流与删除", () => {
    const start = fixture();
    const queue = baseline(start);
    const first = start.segmentsByThread.a;
    cardVersion(first);
    const next = {
      ...start,
      activeThreadId: "b",
      segmentsByThread: { ...start.segmentsByThread, a: inheritStreamFacts(first, [...first]) },
    };
    queue.mark(next, start);
    expect(queue.dirty.size).toBe(0);
    queue.mark({ ...next, segmentsByThread: { b: [] }, streamingByThread: {} }, next);
    expect(queue.dirty).toEqual(new Set(["a", "b"]));
    queue.clear();
    queue.mark({ ...next, threads: [next.threads[0]] }, next);
    expect([...queue.dirty]).toEqual(["b"]);
    expect(queue.listed.has("b")).toBe(false);
  });

  it("一条审批变化不带上别的对话", () => {
    const start = fixture();
    const queue = baseline(start);
    const a = [createSegment("a", "t", 2, "assistant", "tool_permission", "")];
    queue.mark({ ...start, segmentsByThread: { ...start.segmentsByThread, a } }, start);
    expect([...queue.dirty]).toEqual(["a"]);
  });
});
