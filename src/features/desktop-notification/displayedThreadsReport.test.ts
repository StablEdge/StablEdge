// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  chat: {
    activeThreadId: "th-1" as string | null,
    focusedChatGroupId: "g0",
    chatGroups: [] as Array<{ id: string; tabIds: string[]; activeId: string | null }>,
  },
  conversationHidden: false,
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (state: typeof mocks.chat) => unknown) => selector(mocks.chat),
}));
vi.mock("../chat-workspace/chatPaneVisibility", () => ({
  useChatPaneHiddenFlags: () => ({
    file: false,
    conversation: mocks.conversationHidden,
    editor: false,
    terminal: false,
  }),
  resolveChatPaneVisibility: (hidden: { conversation: boolean }) => ({
    conversation: !hidden.conversation,
  }),
}));

import {
  reportDisplayedThreads,
  resetDisplayedThreadsReport,
  useReportChatView,
  useReportDisplayedThreads,
} from "./displayedThreadsReport";

const REPORT = "desktop_notify_report_view";

function reported(): string[][] {
  return mocks.invokeCmd.mock.calls.map(([, args]) => args.threadIds as string[]);
}

describe("displayed threads report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invokeCmd.mockResolvedValue(undefined);
    mocks.chat.activeThreadId = "th-1";
    mocks.chat.chatGroups = [];
    mocks.conversationHidden = false;
    resetDisplayedThreadsReport();
  });

  it("only reports when the displayed list changes", () => {
    reportDisplayedThreads(["th-1"]);
    reportDisplayedThreads(["th-1"]);
    reportDisplayedThreads(["th-2"]);
    reportDisplayedThreads([]);
    reportDisplayedThreads([]);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(REPORT, { threadIds: ["th-1"] });
    expect(reported()).toEqual([["th-1"], ["th-2"], []]);
  });

  it("retries the same list after a failed report", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(new Error("host gone"));
    reportDisplayedThreads(["th-1"]);
    await vi.waitFor(() => expect(mocks.invokeCmd).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    reportDisplayedThreads(["th-1"]);
    expect(mocks.invokeCmd).toHaveBeenCalledTimes(2);
  });

  it("clears the window's entry when the render root unmounts", () => {
    const { rerender, unmount } = renderHook(({ ids }) => useReportDisplayedThreads(ids), {
      initialProps: { ids: ["th-1"] },
    });
    rerender({ ids: ["th-1"] });
    unmount();
    expect(reported()).toEqual([["th-1"], []]);
  });

  it("reports every visible chat group while the chat page is shown", () => {
    mocks.chat.chatGroups = [
      { id: "g0", tabIds: ["th-1"], activeId: "stale" },
      { id: "g1", tabIds: ["th-2"], activeId: "th-2" },
    ];
    renderHook(() => useReportChatView(true));
    expect(reported()).toEqual([["th-1", "th-2"]]);
  });

  it("reports nothing on other pages or with the conversation pane hidden", () => {
    const { rerender } = renderHook(({ shown }) => useReportChatView(shown), {
      initialProps: { shown: true },
    });
    rerender({ shown: false });
    expect(reported()).toEqual([["th-1"], []]);

    mocks.conversationHidden = true;
    rerender({ shown: true });
    expect(reported()).toEqual([["th-1"], []]);
  });
});
