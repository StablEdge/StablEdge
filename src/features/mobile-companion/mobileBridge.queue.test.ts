import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, Thread } from "../../entities/chat/types";
import type { JsonValue } from "../../generated/commands";

const chat = vi.hoisted(() => ({
  state: {} as Record<string, any>,
}));
const pushed = vi.hoisted(() => [] as Array<{ deviceId: string | null; kind: string; body: any }>);

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
const model = vi.hoisted(() => ({
  state: {} as Record<string, any>,
  listeners: new Set<(state: Record<string, any>) => void>(),
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => model.state,
    subscribe: (listener: (state: Record<string, any>) => void) => {
      model.listeners.add(listener);
      return () => model.listeners.delete(listener);
    },
  },
  resolveThreadModelKey: (
    state: { modelByThread: Record<string, string>; selectedModelKey: string },
    threadId: string | null,
  ) => (threadId && state.modelByThread[threadId]) || state.selectedModelKey,
  resolveThreadThinking: () => true,
  resolveModelEffort: (
    models: Array<{ key: string; defaultThinkingEffortId?: string }>,
    key: string,
    efforts: Record<string, string>,
  ) => efforts[key] ?? models.find((m) => m.key === key)?.defaultThinkingEffortId ?? null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({ state: { workspaces: [{ uuid: "w1", name: "Proj" }] } }),
  },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));
const invoked = vi.hoisted(() => [] as Array<{ cmd: string; args: any }>);
vi.mock("../../platform/invoke", () => ({
  invokeCmd: vi.fn(async (cmd: string, args: { originalName: string }) => {
    invoked.push({ cmd, args });
    return {
      id: `tf-${args.originalName}`,
      stored_path: `/conv/t1/in/${args.originalName}`,
      stored_name: args.originalName,
      is_image: args.originalName.endsWith(".png"),
      thumbnail_data_url: null,
    };
  }),
}));
const forkBlock = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../../stores/chatActions/threadForkAction", () => ({
  threadForkBlocker: () => forkBlock.value,
}));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async (deviceId: string | null, kind: string, body: unknown) => {
    pushed.push({ deviceId, kind, body });
    return 1;
  },
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
}));

import { handleInbound, resetMobileBridgeForTest } from "./mobileBridge";

const thread = (id: string): Thread => ({ id, title: id, createdAt: 0, updatedAt: 1 });
const approval = (status = "pending"): ChatSegment => ({
  id: "seg-ap",
  threadId: "t1",
  turnId: "turn",
  seqNo: 1,
  createdAt: 1,
  role: "assistant",
  segType: "tool_permission",
  content: "",
  metadata: { approvalId: "ap1", toolName: "terminal", toolInput: { command: "ls" }, status },
});
const secretQuestion = (): ChatSegment => ({
  ...approval(),
  id: "seg-q",
  segType: "ask_question",
  metadata: {
    questionId: "q1",
    questions: [{ id: "c", question: "Password", options: [], inputKind: "credential" }],
  },
});

const inbound = (type: string, body: Record<string, unknown>) =>
  handleInbound({ device_id: "dev1", frame_id: `f-${type}`, type, body: body as JsonValue });

beforeEach(() => {
  pushed.length = 0;
  resetMobileBridgeForTest();
  model.state = {
    models: [
      { key: "model-a", label: "A", displayName: "Model A" },
      {
        key: "claude-x",
        label: "X",
        displayName: "Claude X",
        defaultThinkingEffortId: "medium",
        thinkingEfforts: [
          { id: "high", display_name: "高" },
          { id: "medium", display_name: "中" },
        ],
      },
      { key: "vip-1", label: "V", displayName: "VIP", accessScope: "dedicated" },
    ],
    selectedModelKey: "model-a",
    modelByThread: {},
    effortByModel: {},
    setThreadModel: vi.fn((threadId: string, key: string) => {
      model.state.modelByThread = { ...model.state.modelByThread, [threadId]: key };
    }),
    selectThreadModelEffort: vi.fn((threadId: string, key: string, effort: string) => {
      model.state.modelByThread = { ...model.state.modelByThread, [threadId]: key };
      model.state.effortByModel = { ...model.state.effortByModel, [key]: effort };
    }),
  };
  const segmentsByThread: Record<string, ChatSegment[]> = { t1: [approval(), secretQuestion()] };
  chat.state = {
    threads: [thread("t1")],
    segmentsByThread,
    renderPagesByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    fileOutputsByThread: {},
    modeByThread: { t1: "plan" } as Record<string, string>,
    setThreadMode: vi.fn(async (threadId: string, mode: string) => {
      chat.state.modeByThread = { ...chat.state.modeByThread, [threadId]: mode };
      return true;
    }),
    sendMessage: vi.fn((options: { onUserSegmentSaved?: () => void }) => {
      options.onUserSegmentSaved?.();
    }),
    createThread: vi.fn((workspace: string | null) => {
      chat.state.threads = [
        ...chat.state.threads,
        { ...thread("t-new"), workspaceUuid: workspace },
      ];
      return "t-new";
    }),
    submitToolApproval: vi.fn(async (approvalId: string, approved: boolean) => {
      segmentsByThread.t1 = segmentsByThread.t1.map((seg) =>
        seg.metadata?.approvalId === approvalId
          ? { ...seg, metadata: { ...seg.metadata, status: approved ? "approved" : "denied" } }
          : seg,
      );
    }),
    submitQuestionAnswer: vi.fn(),
    stopStreaming: vi.fn(),
    ensureThreadHydrated: vi.fn(async () => undefined),
  };
});

describe("message.send while answering", () => {
  it("queues a message for a conversation that is still answering", async () => {
    const { useQueuedMessageStore } = await import("../../stores/queuedMessageStore");
    useQueuedMessageStore.getState().clear("t1");
    chat.state.streamingByThread = { t1: true };
    expect(
      await inbound("message.send", { client_msg_id: "c4", conversation_id: "t1", text: "x" }),
    ).toMatchObject({ ok: true, body: { conversation_id: "t1", queued: true } });
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
    const queue = useQueuedMessageStore.getState().queueByThread.t1 ?? [];
    expect(queue.map((item) => item.options.content)).toEqual(["x"]);
    // 重发同一条不会排两次
    await inbound("message.send", { client_msg_id: "c4", conversation_id: "t1", text: "x" });
    expect(useQueuedMessageStore.getState().queueByThread.t1).toHaveLength(1);
    // 手机能看到排队的那几条
    const { summaryOf } = await import("./bridgeView");
    expect(summaryOf(chat.state.threads.find((t: Thread) => t.id === "t1")).queued).toEqual([
      { id: queue[0].id, text: "x" },
    ]);
    const { withoutFileMarkers } = await import("./bridgeView");
    expect(withoutFileMarkers("<file:f1|a b.png|/tmp/a b.png>  看看")).toBe("看看");
    useQueuedMessageStore.getState().clear("t1");
    expect(summaryOf(chat.state.threads.find((t: Thread) => t.id === "t1")).queued).toBeUndefined();
  });

  it("asks to switch mode after the running turn", async () => {
    chat.state.streamingByThread = { t1: true };
    expect(
      await inbound("message.send", {
        client_msg_id: "c5",
        conversation_id: "t1",
        text: "x",
        mode: "complex",
      }),
    ).toMatchObject({ ok: false, code: "busy" });
  });

  it("queues while an approval card is pending and leaves the card answerable", async () => {
    const { useQueuedMessageStore } = await import("../../stores/queuedMessageStore");
    useQueuedMessageStore.getState().clear("t1");
    // 审批卡挂起时这一轮仍在流式
    chat.state.streamingByThread = { t1: true };
    expect(
      await inbound("message.send", { client_msg_id: "c6", conversation_id: "t1", text: "later" }),
    ).toMatchObject({ ok: true, body: { conversation_id: "t1", queued: true } });
    expect(chat.state.sendMessage).not.toHaveBeenCalled();
    expect(chat.state.stopStreaming).not.toHaveBeenCalled();
    // 卡片没被顶掉：仍能从手机处理，排队的那条也还在
    expect(await inbound("need.resolve", { need_id: "a:ap1", decision: "allow" })).toEqual({
      ok: true,
    });
    const queue = useQueuedMessageStore.getState().queueByThread.t1 ?? [];
    expect(queue.map((item) => item.options.content)).toEqual(["later"]);
    useQueuedMessageStore.getState().clear("t1");
  });
});

describe("models catalog warm-up", () => {
  it("reports desktop_unavailable when the catalog never loads", async () => {
    vi.useFakeTimers();
    try {
      model.state.models = [];
      const pending = inbound("models.list", {});
      await vi.advanceTimersByTimeAsync(6000);
      expect(await pending).toMatchObject({ ok: false, code: "desktop_unavailable" });
      expect(model.listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a catalog that is still loading", async () => {
    const loaded = model.state.models;
    model.state.models = [];
    const pending = inbound("models.list", {});
    await Promise.resolve();
    model.state.models = loaded;
    for (const listener of [...model.listeners]) listener(model.state);
    expect(await pending).toMatchObject({ ok: true });
    expect(model.listeners.size).toBe(0);
  });
});
