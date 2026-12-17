import { describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import { setThreadStatus, threadStatusPatch } from "./streamStatus";

function stateWith(activeThreadId: string | null): ChatState {
  return {
    activeThreadId,
    statusText: "viewing",
    statusTextByThread: {},
  } as Partial<ChatState> as ChatState;
}

function ctxFor(state: ChatState, threadId: string): StreamContext {
  return {
    threadId,
    assistantTurnId: "turn-1",
    get: () => state,
    set: (updater) => {
      const partial = typeof updater === "function" ? updater(state) : updater;
      Object.assign(state, partial);
    },
    scheduleSave: vi.fn(),
  };
}

describe("threadStatusPatch", () => {
  it("writes the frame's own thread and mirrors only when it is the active thread", () => {
    const patch = threadStatusPatch(stateWith("thread-a"), "thread-a", "working");
    expect(patch.statusTextByThread).toEqual({ "thread-a": "working" });
    expect(patch.statusText).toBe("working");
  });

  it("does not leak a background thread's status into the active view", () => {
    const state = stateWith("thread-a");
    setThreadStatus(ctxFor(state, "thread-b"), "background");
    expect(state.statusTextByThread["thread-b"]).toBe("background");
    expect(state.statusText).toBe("viewing");
  });

  it("does not leak into the draft view when no thread is active", () => {
    const state = stateWith(null);
    setThreadStatus(ctxFor(state, "thread-b"), "background");
    expect(state.statusTextByThread["thread-b"]).toBe("background");
    expect(state.statusText).toBe("viewing");
  });
});
