import { beforeEach, describe, expect, it, vi } from "vitest";

const createThread = vi.hoisted(() => vi.fn(() => "thread-new"));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ createThread }) },
}));

const queueComposerInsert = vi.hoisted(() => vi.fn());
vi.mock("./composerInsert", () => ({ queueComposerInsert }));

import { referenceThreadInNewChat } from "./threadReference";

describe("referenceThreadInNewChat", () => {
  beforeEach(() => {
    createThread.mockClear();
    queueComposerInsert.mockClear();
  });

  it("按被引用对话的项目新开一条对话，并把 conversation 引用排进它的输入框", () => {
    referenceThreadInNewChat({ id: "thread-1", title: "排查登录", workspaceUuid: "ws-1" });

    expect(createThread).toHaveBeenCalledWith("ws-1");
    const [threadId, content] = queueComposerInsert.mock.calls[0];
    expect(threadId).toBe("thread-new");
    expect(content).toEqual([
      expect.objectContaining({
        kind: "contextRef",
        ref: expect.objectContaining({
          kind: "conversation",
          title: "排查登录",
          target: "thread-1",
        }),
      }),
    ]);
  });

  it("没有项目归属的对话（全局）新开在无项目对话里", () => {
    referenceThreadInNewChat({ id: "thread-2", title: "闲聊", workspaceUuid: null });
    expect(createThread).toHaveBeenCalledWith(null);
  });
});
