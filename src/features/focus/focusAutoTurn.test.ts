import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { CMD } from "../../platform/commands";
import type { AccountScopeToken } from "../../generated/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
vi.mock(import("../../platform/accountScope"), async (importOriginal) => ({
  ...(await importOriginal()),
  requireAccountScopeToken: () => "scope" as unknown as AccountScopeToken,
}));

vi.mock("../../i18n", () => {
  const t = (key: string, options?: object) => `${key} ${JSON.stringify(options ?? {})}`;
  return { i18n: { t, getFixedT: () => t } };
});

const sendMessage = vi.hoisted(() => vi.fn());
vi.mock("../../stores/chatStore", async () => {
  const { create: createStore } = await import("zustand");
  return {
    useChatStore: createStore(() => ({
      activeThreadId: "t1" as string | null,
      streamingByThread: {} as Record<string, unknown>,
      modeTransitioningByThread: {} as Record<string, boolean>,
      sendMessage,
    })),
  };
});
vi.mock("../../stores/modelStore", () => ({
  useModelStore: create(() => ({ models: [], effortByModel: {} })),
  resolveThreadModelKey: () => "m1",
  resolveThreadThinking: () => true,
  resolveModelEffort: () => null,
}));
vi.mock("../plugin-workspace/agentBindings", () => ({
  bindingsForThread: () => [],
}));

import {
  HOUR_LIMIT,
  MIN_TURN_GAP_MS,
  SETTLE_MS,
  installFocusAutoTurns,
  noteFocusChange,
  noteFocusFileHit,
  noteFocusTerminalTrigger,
  resetFocusAutoTurns,
} from "./focusAutoTurn";
import { useChatStore } from "../../stores/chatStore";
import { useFocusFileStore } from "./focusFileStore";
import { useFocusStore } from "./focusStore";
import { TERMINAL_EXCERPT_LINES } from "./focusTerminals";
import { useFocusTerminalStore } from "./focusTerminalStore";
import { displayWatch, portalWatch, windowWatch } from "./focusAutoTurnTestFixtures";

const setChat = (patch: Record<string, unknown>) =>
  useChatStore.setState(patch as Partial<ReturnType<typeof useChatStore.getState>>);
let uninstall: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  resetFocusAutoTurns();
  invokeCmd.mockReset();
  sendMessage.mockReset();
  sendMessage.mockResolvedValue(undefined);
  invokeCmd.mockImplementation((cmd: string) =>
    cmd === CMD.FOCUS_SNAPSHOT
      ? Promise.resolve({ stored_path: "C:/in/shot.jpg", stored_name: "shot.jpg" })
      : Promise.reject(new Error(`unexpected ${cmd}`)),
  );
  setChat({ activeThreadId: "t1", streamingByThread: {}, modeTransitioningByThread: {} });
  useFocusStore.setState({
    sessionByThread: {
      t1: { startedAt: 0, watches: [windowWatch, displayWatch], changes: [] },
    },
    errorByThread: {},
  });
  useFocusTerminalStore.setState({ byThread: {} });
  useFocusFileStore.setState({ byThread: {} });
  uninstall = installFocusAutoTurns();
});

afterEach(() => {
  uninstall();
  vi.useRealTimers();
});

describe("focus auto turns", () => {
  it("batches changes and sends one focus turn with a screenshot once the screen settles", async () => {
    noteFocusChange("t1", "w-win");
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 500);
    noteFocusChange("t1", "w-win");
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 500);
    expect(sendMessage).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const options = sendMessage.mock.calls[0][0];
    expect(options).toMatchObject({ threadId: "t1", chatMode: "focus", modelKey: "m1" });
    expect(options.content).toContain("WeChat");
    expect(options.imageAttachments).toEqual([
      { path: "C:/in/shot.jpg", name: "shot.jpg", mime_type: "image/jpeg" },
    ]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FOCUS_SNAPSHOT, {
      target: windowWatch.candidate.target,
      threadId: "t1",
      scopeToken: "scope",
      regions: windowWatch.regions,
    });
  });

  it("holds the batch while the conversation is answering and sends after it ends", async () => {
    setChat({ streamingByThread: { t1: { streamId: "s" } } });
    noteFocusChange("t1", "w-win");
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 1000);
    expect(sendMessage).not.toHaveBeenCalled();

    setChat({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(MIN_TURN_GAP_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("ignores display changes while answering, since the screen may show this app", async () => {
    setChat({ streamingByThread: { t1: { streamId: "s" } } });
    noteFocusChange("t1", "w-disp");
    setChat({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(SETTLE_MS + MIN_TURN_GAP_MS);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("ignores changes on a dialog-picked screen while this app is in front", async () => {
    useFocusStore.setState({
      sessionByThread: { t1: { startedAt: 0, watches: [portalWatch], changes: [] } },
    });
    const doc = { visibilityState: "visible", hasFocus: () => true };
    vi.stubGlobal("document", doc);
    try {
      noteFocusChange("t1", "w-portal");
      await vi.advanceTimersByTimeAsync(SETTLE_MS + MIN_TURN_GAP_MS);
      expect(sendMessage).not.toHaveBeenCalled();

      // 本应用退到后台：变化照常算。
      doc.hasFocus = () => false;
      noteFocusChange("t1", "w-portal");
      await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does nothing once focus has ended", async () => {
    noteFocusChange("t1", "w-win");
    useFocusStore.setState({ sessionByThread: {} });
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("sends terminal hits with the latest output and no screenshot", async () => {
    useFocusTerminalStore.setState({
      byThread: {
        t1: {
          exec: true,
          watches: [
            {
              watchId: "tw1",
              target: {
                shellId: "term-1",
                label: "bash ~",
                kind: "ssh",
                owner: "user",
                exitCodeSupported: false,
              },
              stopped: null,
              lastTrigger: {
                watch_id: "tw1",
                shell_id: "term-1",
                reason: "keyword",
                keyword: "error",
                exit_code: null,
                code_source: null,
                line: "ERROR db down",
              },
              lastTriggerAt: 0,
            },
          ],
        },
      },
    });
    invokeCmd.mockImplementation((cmd: string) =>
      cmd === CMD.FOCUS_TERMINAL_EXCERPT
        ? Promise.resolve("ERROR db down")
        : Promise.reject(new Error(`unexpected ${cmd}`)),
    );

    noteFocusTerminalTrigger("t1", "tw1");
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 100);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const options = sendMessage.mock.calls[0][0];
    expect(options.content).toContain("focus.auto.terminal");
    expect(options.content).toContain("```text\nERROR db down\n```");
    expect(options.imageAttachments).toBeUndefined();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.FOCUS_TERMINAL_EXCERPT, {
      shellId: "term-1",
      maxLines: TERMINAL_EXCERPT_LINES,
    });
  });

  it("ignores terminal hits while answering, since the agent's own commands print there", async () => {
    useFocusTerminalStore.setState({
      byThread: {
        t1: {
          exec: true,
          watches: [
            {
              watchId: "tw1",
              target: {
                shellId: "term-1",
                label: "bash",
                kind: "local",
                owner: "user",
                exitCodeSupported: true,
              },
              stopped: null,
              lastTrigger: null,
              lastTriggerAt: null,
            },
          ],
        },
      },
    });
    setChat({ streamingByThread: { t1: { streamId: "s" } } });
    noteFocusTerminalTrigger("t1", "tw1");
    setChat({ streamingByThread: {} });
    noteFocusTerminalTrigger("t1", "tw1");
    await vi.advanceTimersByTimeAsync(SETTLE_MS + MIN_TURN_GAP_MS);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("keeps log file hits while answering and sends the excerpt captured at the hit", async () => {
    const hit = {
      classId: 1,
      keyword: "Exception",
      line: "IllegalStateException: boom",
      excerpt: "before\nIllegalStateException: boom\nafter",
      repeats: 36,
      at: 0,
    };
    useFocusFileStore.setState({
      byThread: {
        t1: [
          {
            watchId: "fw1",
            target: { source: { kind: "local", path: "D:\\logs\\app.log" } },
            stopped: null,
            status: null,
            pending: [hit],
            lastHit: hit,
          },
        ],
      },
    });
    setChat({ streamingByThread: { t1: { streamId: "s" } } });
    noteFocusFileHit("t1", "fw1");
    await vi.advanceTimersByTimeAsync(SETTLE_MS + 1000);
    expect(sendMessage).not.toHaveBeenCalled();

    setChat({ streamingByThread: {} });
    await vi.advanceTimersByTimeAsync(MIN_TURN_GAP_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const { content, imageAttachments } = sendMessage.mock.calls[0][0];
    expect(content).toContain("focus.auto.file");
    expect(content).toContain("app.log");
    expect(content).toContain("focus.file.merged");
    expect(content).toContain("```text\nbefore\nIllegalStateException: boom\nafter\n```");
    expect(imageAttachments).toBeUndefined();
    expect(useFocusFileStore.getState().byThread.t1[0].pending).toEqual([]);
  });

  it("stops after the hourly limit and says so on the focus bar", async () => {
    for (let i = 0; i < HOUR_LIMIT + 1; i += 1) {
      noteFocusChange("t1", "w-win");
      await vi.advanceTimersByTimeAsync(MIN_TURN_GAP_MS + SETTLE_MS);
    }
    expect(sendMessage).toHaveBeenCalledTimes(HOUR_LIMIT);
    expect(useFocusStore.getState().errorByThread.t1).toBeTruthy();
  });
});
