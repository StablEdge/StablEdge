import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn() },
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  CommandError: class CommandError extends Error {
    static is(): boolean {
      return false;
    }
  },
}));
vi.mock("../chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
vi.mock("./streamRecovery", () => ({
  attachStreamListener: vi.fn(() => new Promise<void>(() => {})),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));

import type { ChatSegment } from "../../entities/chat/types";
import { useModelStore } from "../modelStore";
import { createSendActions } from "./sendActions";

describe("sendMessage image persistence", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    useModelStore.setState({
      models: [{ key: "chat-model", label: "Chat", displayName: "Chat" }],
      selectedModelKey: "chat-model",
      catalogStatus: "ready",
    });
  });

  it("persists normalized image metadata on the user segment in input order", () => {
    const previous: ChatSegment = {
      id: "old-user",
      threadId: "t1",
      turnId: "old-turn",
      seqNo: 1,
      createdAt: 1,
      role: "user",
      segType: "user",
      content: "old",
    };
    const state: any = {
      activeThreadId: "t1",
      segmentsByThread: { t1: [previous] },
      streamingByThread: {},
      isStreaming: false,
      currentStreamingTurnId: null,
      statusTextByThread: {},
      statusText: null,
      threads: [{ id: "t1", title: "existing", createdAt: 1, updatedAt: 1 }],
      createThread: vi.fn(),
    };
    const set = (update: any) => {
      Object.assign(state, typeof update === "function" ? update(state) : update);
    };
    const actions = createSendActions(set, () => state);

    actions.sendMessage({
      threadId: "t1",
      content: "compare",
      modelKey: "chat-model",
      imageAttachments: [
        { path: " D:/in/first.png ", name: " first.png ", mime_type: "IMAGE/PNG" },
        { path: "D:/in/second.webp", name: "second.webp", mime_type: "image/webp" },
      ],
    });

    const user = state.segmentsByThread.t1.find(
      (segment: ChatSegment) => segment.content === "compare",
    );
    expect(user.metadata.imageAttachments).toEqual([
      { path: "D:/in/first.png", name: "first.png", mime_type: "image/png" },
      { path: "D:/in/second.webp", name: "second.webp", mime_type: "image/webp" },
    ]);
    expect(JSON.stringify(user)).not.toContain("base64");
  });

  it("blocks an unavailable model before any IPC call", () => {
    const state: any = {
      activeThreadId: "t1",
      segmentsByThread: { t1: [] },
      streamingByThread: {},
      errorNoticeByThread: {},
      threads: [{ id: "t1", title: "existing", createdAt: 1, updatedAt: 1 }],
      createThread: vi.fn(),
    };
    const set = (update: any) => {
      Object.assign(state, typeof update === "function" ? update(state) : update);
    };

    createSendActions(set, () => state).sendMessage({
      threadId: "t1",
      content: "blocked",
      modelKey: "auto",
    });

    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(state.segmentsByThread.t1).toEqual([]);
    expect(state.errorNoticeByThread.t1.decision.textKey).toBe("errors.codes.modelNotFound");
  });
});
