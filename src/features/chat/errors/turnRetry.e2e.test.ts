/**
 * 错误条重试（Q-86）端到端：真实发送链路 + mock SSE 错误帧（SKILL_AUTHORITY_UNAVAILABLE、
 * retryable=true、未派发到 provider）。重试后 wire 上只有一条用户消息（history 不含它、message
 * 为原文），store 里用户段仍只有一条且 id 不变；重跑正常收尾后同样只有一条。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const startAgentStream = vi.hoisted(() => vi.fn(async (_request: unknown) => undefined));
const invokeCmd = vi.hoisted(() => vi.fn(async (_cmd: string, _args?: unknown) => undefined));

vi.mock("../../../api/client", () => ({ apiClient: { ensureFreshToken: vi.fn() } }));
vi.mock("../../../api/agent/startAgentStream", () => ({
  startAgentStream: (request: unknown) => startAgentStream(request),
}));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (cmd: string, args?: unknown) => invokeCmd(cmd, args),
}));
// chatStore 加载时就会调用 onThreadSaveFailed 订阅保存失败，mock 里少了它整个文件起不来；
// 流处理与切换对话路径会用到的两项也一并给成空实现。
vi.mock("../../../stores/chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
  scheduleStreamingSave: vi.fn(),
  flushThreadSave: vi.fn(async () => undefined),
  hasPendingThreadSave: vi.fn(() => false),
  onThreadSaveFailed: vi.fn(() => () => undefined),
}));
vi.mock("../../../stores/chatActions/streamRecovery", () => ({
  attachStreamListener: vi.fn(async () => undefined),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));
vi.mock("../../plugin-workspace/agentBindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-workspace/agentBindings")>()),
  withPluginBindings: (options: unknown) => options,
}));
vi.mock("../../../stores/streamHandlers/streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
}));
vi.mock("../../desktop-notification/turnSummaryNotifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../desktop-notification/turnSummaryNotifications")>()),
  awaitTurnSummary: vi.fn(),
  flushTurnSummary: vi.fn(),
  hasHeldConfirmations: vi.fn(() => false),
  settleInterruptedTurn: vi.fn(),
}));
vi.mock("../../enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

import type { ChatSegment } from "../../../entities/chat/types";
import { DAB_ERROR_CODE } from "../../../entities/errors";
import { markThreadHydrated } from "../../../stores/chatHydrationGate";
import { createSendActions } from "../../../stores/chatActions/sendActions";
import { useModelStore } from "../../../stores/modelStore";
import { handleStreamEnd } from "../../../stores/streamHandlers/streamEnd";
import type { StreamContext } from "../../../stores/streamHandlers/streamSegments";
import { resetTurnRetryForTests, retryableTurnOf, retryFailedTurn } from "./turnRetry";
import { resetRetryableTurnsForTests } from "./turnRetryRegistry";

const MODEL = "chat-model";
const T = "thread-e2e";
const QUESTION = "帮我查一下这个技能";

/** mock SSE：sidecar 透传的 Skill 授权服务暂不可用错误帧（provider 未派发）。 */
const SKILL_AUTHORITY_ERROR_FRAME = {
  type: "error",
  code: DAB_ERROR_CODE.SKILL_AUTHORITY_UNAVAILABLE,
  error: "skill authority unavailable",
  retryable: true,
  provider_dispatched: false,
  status: 503,
  category: "dab_skill",
};

interface WireRequest {
  message: string;
  stream_id: string;
  assistant_turn_id: string;
  history: unknown[];
  plugin_chips?: unknown;
}

function setup() {
  // 最小假 store，与 sendDispatch.streamActive.test 同一做法；发送链路与收尾都是真实实现。
  const state: any = {
    activeThreadId: T,
    segmentsByThread: { [T]: [] },
    renderPagesByThread: {},
    hydratedRevisionByThread: { [T]: 0 },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    completedUnreadThreadIds: [],
    interruptedThreadIds: [],
    threads: [{ id: T, title: "existing", createdAt: 1, updatedAt: 1 }],
    createThread: vi.fn(),
    ensureThreadHydrated: vi.fn(async () => undefined),
    updatePlanStatus: vi.fn(),
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const get = () => state;
  const actions = createSendActions(set, get);
  state.sendMessage = actions.sendMessage;
  const api = { getState: get, setState: set } as unknown as Parameters<typeof retryFailedTurn>[1];
  const userSegments = (): ChatSegment[] =>
    state.segmentsByThread[T].filter((s: ChatSegment) => s.role === "user");
  const endCurrentStream = (evt: Record<string, unknown>) => {
    const streaming = state.streamingByThread[T];
    const ctx = {
      threadId: T,
      assistantTurnId: streaming.turnId,
      streamId: streaming.streamId,
      set,
      get,
      scheduleSave: vi.fn(),
    } as unknown as StreamContext;
    handleStreamEnd(evt, ctx);
  };
  return { state, actions, api, userSegments, endCurrentStream };
}

const wireRequests = () => startAgentStream.mock.calls.map(([request]) => request as WireRequest);

describe("retry after a mock SSE SKILL_AUTHORITY_UNAVAILABLE error", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRetryableTurnsForTests();
    resetTurnRetryForTests();
    markThreadHydrated(T);
    useModelStore.setState({
      models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL,
    });
  });

  it("reruns the same turn in place: one user message on the wire and in the store", async () => {
    const { state, actions, api, userSegments, endCurrentStream } = setup();

    actions.sendMessage({ threadId: T, content: QUESTION, modelKey: MODEL });
    await vi.waitFor(() => expect(wireRequests()).toHaveLength(1));
    const [original] = userSegments();
    expect(original.content).toBe(QUESTION);

    endCurrentStream(SKILL_AUTHORITY_ERROR_FRAME);
    const notice = state.errorNoticeByThread[T];
    expect(notice.decision.canRetry).toBe(true);
    expect(notice.decision.pausesQueue).toBe(true);
    // 未派发：没有任何回答片段，空占位已在收尾时删掉。
    expect(state.segmentsByThread[T].map((s: ChatSegment) => s.id)).toEqual([original.id]);
    expect(retryableTurnOf(state, T, notice)).not.toBeNull();

    await expect(retryFailedTurn(T, api)).resolves.toBe(true);
    expect(state.errorNoticeByThread[T]).toBeUndefined();
    await vi.waitFor(() => expect(wireRequests()).toHaveLength(2));

    const [first, rerun] = wireRequests();
    expect(rerun.message).toBe(QUESTION);
    expect(JSON.stringify(rerun.history)).not.toContain(QUESTION);
    expect(rerun.history).toEqual(first.history);
    expect(rerun.stream_id).not.toBe(first.stream_id);
    expect(rerun.assistant_turn_id).not.toBe(first.assistant_turn_id);
    expect(userSegments().map((s) => s.id)).toEqual([original.id]);
    expect(state.streamingByThread[T]).toMatchObject({ streamId: rerun.stream_id });

    endCurrentStream({ type: "done" });
    expect(userSegments().map((s) => s.id)).toEqual([original.id]);
    expect(state.errorNoticeByThread[T]).toBeUndefined();
    expect(state.streamingByThread[T]).toBeUndefined();
    // 成功收尾后旧错误条的那一轮已不可重跑。
    expect(retryableTurnOf(state, T, notice)).toBeNull();
  });

  it("插件包裹以 plugin_chips 上线，错误条重试时原样再带", async () => {
    const { actions, api, endCurrentStream } = setup();
    const pluginChips = [
      {
        pluginId: "dev.example.plugin",
        chipId: "report",
        label: "月报",
        ref: "doc-1",
        text: "上下文正文",
        title: "月度报告",
        pluginName: "示例插件",
      },
      // 只有标题，没有正文也没有 ref：不上线。
      {
        pluginId: "dev.example.plugin",
        chipId: "bare",
        label: "空",
        ref: null,
        text: null,
        title: "空",
      },
    ];
    const expected = [
      {
        plugin_id: "dev.example.plugin",
        plugin_name: "示例插件",
        chip_id: "report",
        label: "月报",
        ref: "doc-1",
        text: "上下文正文",
      },
    ];

    const send = { threadId: T, content: QUESTION, modelKey: MODEL, pluginChips };
    actions.sendMessage(send);
    await vi.waitFor(() => expect(wireRequests()).toHaveLength(1));
    expect(wireRequests()[0].plugin_chips).toEqual(expected);

    endCurrentStream(SKILL_AUTHORITY_ERROR_FRAME);
    await expect(retryFailedTurn(T, api)).resolves.toBe(true);
    await vi.waitFor(() => expect(wireRequests()).toHaveLength(2));
    expect(wireRequests()[1].plugin_chips).toEqual(expected);
  });
});
