import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({
  switchThread: vi.fn(),
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat },
}));

vi.mock("../../platform/listen", () => ({
  listenHostEventInWindow: vi.fn(() => Promise.resolve(() => {})),
}));

import { revealNotificationTarget } from "./useDesktopNotificationActivation";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";

describe("revealNotificationTarget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns to the chat page before switching to the notifying thread", () => {
    const calls: string[] = [];
    chat.switchThread.mockImplementation(() => calls.push("switch"));

    revealNotificationTarget({ kind: "thread", thread_id: "thread-1" }, () => {
      calls.push("chat-page");
    });

    expect(chat.switchThread).toHaveBeenCalledWith("thread-1", "notification");
    expect(calls).toEqual(["chat-page", "switch"]);
  });

  it("requests a reveal of the anchored segment before switching when the target carries one", () => {
    let revealAtSwitch: unknown;
    chat.switchThread.mockImplementation(() => {
      revealAtSwitch = useConversationFindStore.getState().revealByThread["thread-2"];
    });

    revealNotificationTarget(
      { kind: "thread", thread_id: "thread-2", segment_id: "plan:p1" },
      () => {},
    );

    expect(revealAtSwitch).toMatchObject({ segmentId: "plan:p1" });
  });

  it("leaves the reveal state alone when the target has no anchor", () => {
    revealNotificationTarget({ kind: "thread", thread_id: "thread-3" }, () => {});
    expect(useConversationFindStore.getState().revealByThread["thread-3"]).toBeUndefined();
  });

  it("does not switch threads or pages for a conversation target", () => {
    const showChatPage = vi.fn();
    revealNotificationTarget({ kind: "conversation", id: "colleague:s1" }, showChatPage);
    expect(showChatPage).not.toHaveBeenCalled();
    expect(chat.switchThread).not.toHaveBeenCalled();
  });
});
