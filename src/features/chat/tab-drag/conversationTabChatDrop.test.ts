import { beforeEach, describe, expect, it, vi } from "vitest";

const drag = vi.hoisted(() => ({
  over: false,
  deliver: vi.fn((_refs: unknown[]) => true),
  setActive: vi.fn(),
}));

vi.mock("../../../platform/localFileDrag", () => ({
  isOverChatDropzone: () => drag.over,
  deliverReferencesToChat: drag.deliver,
  setChatDropActive: drag.setActive,
}));

import {
  chatReferenceFromConversationTab,
  onConversationTabDragEnd,
  onConversationTabDragMove,
  onConversationTabDrop,
} from "./conversationTabChatDrop";

beforeEach(() => {
  drag.over = false;
  drag.deliver.mockClear();
  drag.setActive.mockClear();
});

describe("chatReferenceFromConversationTab", () => {
  it("maps a conversation tab to a conversation reference", () => {
    expect(chatReferenceFromConversationTab("thread-1", "检查知识库工具缺陷")).toMatchObject({
      kind: "conversation",
      title: "检查知识库工具缺陷",
      target: "thread-1",
    });
  });

  it("maps a subagent tab to a subagent reference on its worker id", () => {
    expect(chatReferenceFromConversationTab("subagent-w-9", "")).toMatchObject({
      kind: "sub_agent",
      title: "w-9",
      target: "w-9",
    });
  });

  it("returns null for an empty id", () => {
    expect(chatReferenceFromConversationTab("", "x")).toBeNull();
  });
});

describe("conversation tab drop into chat", () => {
  it("highlights the composer only while over it", () => {
    onConversationTabDragMove(1, 1);
    expect(drag.setActive).toHaveBeenLastCalledWith(false);
    drag.over = true;
    onConversationTabDragMove(1, 1);
    expect(drag.setActive).toHaveBeenLastCalledWith(true);
    onConversationTabDragEnd();
    expect(drag.setActive).toHaveBeenLastCalledWith(false);
  });

  it("delivers a reference when released over the composer", () => {
    drag.over = true;
    expect(onConversationTabDrop("thread-1", "编写项目AGENTS.MD", 5, 5)).toBe(true);
    expect(drag.deliver).toHaveBeenCalledTimes(1);
    expect(drag.deliver.mock.calls[0][0]).toEqual([
      expect.objectContaining({ kind: "conversation", target: "thread-1" }),
    ]);
  });

  it("ignores releases elsewhere", () => {
    expect(onConversationTabDrop("thread-1", "t", 5, 5)).toBe(false);
    expect(drag.deliver).not.toHaveBeenCalled();
  });
});
