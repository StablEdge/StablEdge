/** 限时卡到点：桥自己排一次推送，报 need.closed(expired)。替身照 mobileBridge.test.ts，状态只留本用例用到的。 */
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
  };
  chat.state = {
    threads: [thread("t1")],
    segmentsByThread: { t1: [approval(), secretQuestion()] } as Record<string, ChatSegment[]>,
    renderPagesByThread: {},
    streamingByThread: {},
    modeTransitioningByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    fileOutputsByThread: {},
    modeByThread: { t1: "plan" } as Record<string, string>,
    submitToolApproval: vi.fn(),
    submitQuestionAnswer: vi.fn(),
    stopStreaming: vi.fn(),
    ensureThreadHydrated: vi.fn(async () => undefined),
  };
});

describe("timed card expiry", () => {
  it("closes a timed card as expired at its deadline even if the turn is still running", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(5_000_000);
      resetMobileBridgeForTest(["dev1"]);
      chat.state.segmentsByThread.t1 = [
        {
          ...secretQuestion(),
          createdAt: 5_000_000,
          metadata: { questionId: "q9", question: "清理旧分支？", timeoutSeconds: 30 },
        },
      ];
      chat.state.streamingByThread = { t1: true };
      expect(await inbound("sync", {})).toEqual({ ok: true });
      const snapshot = pushed.find((frame) => frame.kind === "snapshot");
      expect(snapshot?.body.needs).toMatchObject([{ id: "q:q9", expires_at: 5_030_000 }]);
      pushed.length = 0;

      vi.advanceTimersByTime(29_000);
      expect(pushed.filter((frame) => frame.kind === "need.closed")).toEqual([]);
      vi.advanceTimersByTime(3_000);
      expect(pushed.filter((frame) => frame.kind === "need.closed")).toMatchObject([
        { deviceId: null, body: { need_id: "q:q9", resolution: "expired", by: "timeout" } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
