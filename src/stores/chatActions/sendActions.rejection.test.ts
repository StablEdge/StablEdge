import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn() },
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async () => undefined),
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
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { initI18n } from "../../i18n";
import { useModelStore } from "../modelStore";
import { createSendActions } from "./sendActions";

const MODEL = "chat-model";

function setup(extra: Record<string, unknown> = {}) {
  const state: any = {
    activeThreadId: "t1",
    segmentsByThread: { t1: [] },
    streamingByThread: {},
    statusTextByThread: {},
    threads: [{ id: "t1", title: "existing", createdAt: 1, updatedAt: 1 }],
    createThread: vi.fn(),
    ...extra,
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const actions = createSendActions(set, () => state);
  state.sendMessage = actions.sendMessage;
  const userSegments = (): ChatSegment[] =>
    state.segmentsByThread.t1.filter((s: ChatSegment) => s.segType === "user");
  return { state, actions, userSegments };
}

describe("sendMessage rejection callbacks", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    useModelStore.setState({
      models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL,
    });
  });

  it("reports a rejected send once and writes no user segment", () => {
    const { actions, userSegments } = setup({
      streamingByThread: { t1: { turnId: "busy", streamId: "busy" } },
    });
    const onRejected = vi.fn();
    const onUserSegmentSaved = vi.fn();

    actions.sendMessage({
      threadId: "t1",
      content: "结论",
      modelKey: MODEL,
      onRejected,
      onUserSegmentSaved,
    });

    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(onUserSegmentSaved).not.toHaveBeenCalled();
    expect(userSegments()).toEqual([]);
  });

  it("does not call onRejected for an accepted send", () => {
    const { actions, userSegments } = setup();
    const onRejected = vi.fn();
    actions.sendMessage({ threadId: "t1", content: "你好", modelKey: MODEL, onRejected });
    expect(onRejected).not.toHaveBeenCalled();
    expect(userSegments()).toHaveLength(1);
  });

  it("drops a deferred send the caller abandoned while the thread was hydrating", async () => {
    let finishHydration: () => void = () => {};
    const ensureThreadHydrated = vi.fn(
      () => new Promise<void>((resolve) => (finishHydration = resolve)),
    );
    const { actions, userSegments } = setup({ ensureThreadHydrated });
    let abandoned = false;
    const onRejected = vi.fn();
    const onUserSegmentSaved = vi.fn();

    actions.sendMessage({
      threadId: "t1",
      content: "结论",
      modelKey: MODEL,
      onRejected,
      onUserSegmentSaved,
      isAbandoned: () => abandoned,
    });
    expect(ensureThreadHydrated).toHaveBeenCalledTimes(1);
    abandoned = true;
    finishHydration();
    await vi.waitFor(() => expect(ensureThreadHydrated).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(userSegments()).toEqual([]);
    expect(onUserSegmentSaved).not.toHaveBeenCalled();
    expect(onRejected).not.toHaveBeenCalled();
  });

  it("reports a rejected send when hydration fails", async () => {
    const ensureThreadHydrated = vi.fn(async () => {
      throw new Error("offline");
    });
    const { actions, userSegments } = setup({ ensureThreadHydrated });
    const onRejected = vi.fn();

    actions.sendMessage({ threadId: "t1", content: "结论", modelKey: MODEL, onRejected });

    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(userSegments()).toEqual([]);
  });

  it.each([
    ["systemOrigin", { systemOrigin: { kind: "subagent_results" } }],
    ["peerMessages", { peerMessages: [{ id: "m1" }] }],
    ["compactOnly", { compactOnly: true }],
    ["resume", { resume: true }],
    ["planContext", { planContext: { plan_id: "p1", title: "t", summary: "", todos: [] } }],
  ])("rejects a programmatic %s send without an explicit threadId", (_name, extra) => {
    const { actions, userSegments } = setup();
    const onRejected = vi.fn();
    actions.sendMessage({
      content: "x",
      modelKey: MODEL,
      onRejected,
      ...(extra as Record<string, unknown>),
    });
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(userSegments()).toEqual([]);
  });

  it("still falls back to the active thread for a plain user send without threadId", () => {
    const { actions, userSegments } = setup();
    const onRejected = vi.fn();
    actions.sendMessage({ content: "你好", modelKey: MODEL, onRejected });
    expect(onRejected).not.toHaveBeenCalled();
    expect(userSegments()).toHaveLength(1);
  });

  it("rejects sub-agent threads without a dialog state (Team members, read-only views)", () => {
    const { actions } = setup({ subagentTabs: {} });
    const onRejected = vi.fn();
    actions.sendMessage({
      threadId: "subagent-team-x",
      content: "hi",
      modelKey: MODEL,
      onRejected,
    });
    expect(onRejected).toHaveBeenCalledTimes(1);
  });

  it("routes an idle interactive sub-agent tab to agent_workers_message instead of a stream", async () => {
    const tab = {
      threadId: "subagent-w1",
      parentThreadId: "t1",
      workspaceUuid: null,
      title: "调研",
      workerId: "w1",
      phase: "idle",
      interactive: true,
    };
    const { actions, state } = setup({ subagentTabs: { "subagent-w1": tab } });
    vi.mocked(invokeCmd).mockResolvedValueOnce({ ok: true } as never);
    const onRejected = vi.fn();
    actions.sendMessage({
      threadId: "subagent-w1",
      content: "再查一下",
      modelKey: MODEL,
      onRejected,
    });
    await vi.waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_WORKERS_MESSAGE, {
        threadId: "t1",
        workerId: "w1",
        message: "再查一下",
      }),
    );
    expect(onRejected).not.toHaveBeenCalled();
    expect(state.streamingByThread["subagent-w1"]).toBeUndefined();
  });
});
