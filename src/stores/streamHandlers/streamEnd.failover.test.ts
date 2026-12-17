/**
 * 收尾时的兜底切换处理（0.4.6-2）：这一轮遇到过模型不可用就顺带刷新目录；以错误结束时把最后一次
 * 切换标为「也没有成功」；错误条诊断报告带这一轮实际应答 / 试过的模型。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { DAB_ERROR_CODE } from "../../entities/errors";
import type { ChatState } from "../chatState";
import { useModelStore } from "../modelStore";
import { createSegment } from "../renderTurns";
import { handleStreamEnd } from "./streamEnd";
import type { StreamContext } from "./streamSegments";

vi.mock("./streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyFocusReply: vi.fn(),
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-1";
const TURN = "turn-assistant-1";

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx };
}

function failover(seqNo: number, fromModel: string, toModel: string, reason: string) {
  return createSegment(TID, TURN, seqNo, "assistant", "model_failover", "", {
    id: `failover-${seqNo}`,
    metadata: { fromModel, toModel, reason, source: "agent", respondedModelKey: toModel },
  });
}

const errorFrame = (code: string) => ({
  type: "error",
  code,
  message: "boom",
  retryable: false,
});

let loadModels: ReturnType<typeof vi.fn<() => Promise<void>>>;

beforeEach(() => {
  loadModels = vi.fn<() => Promise<void>>(() => Promise.resolve());
  useModelStore.setState({ loadModels });
});

describe("收尾时的兜底切换处理", () => {
  it("这一轮有过 model_unavailable 切换：即使最后成功也刷新目录，且不标失败", () => {
    const { state, ctx } = createCtx([failover(1, "a", "b", "model_unavailable")]);
    handleStreamEnd({ type: "done" }, ctx);
    expect(loadModels).toHaveBeenCalledTimes(1);
    expect(state.segmentsByThread[TID][0].metadata).not.toHaveProperty("failoverFailed");
  });

  it("其它原因的切换不额外刷新目录", () => {
    const { ctx } = createCtx([failover(1, "a", "b", "rate_limited")]);
    handleStreamEnd({ type: "done" }, ctx);
    expect(loadModels).not.toHaveBeenCalled();
  });

  it("以错误结束：最后一次切换标失败，错误条报告带实际应答与试过的模型", () => {
    const { state, ctx } = createCtx([
      failover(1, "a", "b", "quota_exhausted"),
      failover(2, "b", "c", "rate_limited"),
    ]);
    handleStreamEnd(errorFrame(DAB_ERROR_CODE.PROVIDER_QUOTA_EXHAUSTED), ctx);

    const segs = state.segmentsByThread[TID];
    expect(segs.find((s) => s.id === "failover-2")?.metadata).toMatchObject({
      failoverFailed: true,
    });
    expect(segs.find((s) => s.id === "failover-1")?.metadata).not.toHaveProperty("failoverFailed");
    const notice = state.errorNoticeByThread[TID];
    expect(notice?.decision.actions).toContain("pick_model");
    expect(notice?.report).toMatchObject({
      responded_model: "c",
      fallback_models: "a -> b -> c",
    });
  });

  it("MODEL_UNAVAILABLE_NO_FALLBACK 按目录策略刷新模型并给出换模型动作", () => {
    const { state, ctx } = createCtx([]);
    handleStreamEnd(errorFrame(DAB_ERROR_CODE.MODEL_UNAVAILABLE_NO_FALLBACK), ctx);
    expect(loadModels).toHaveBeenCalledTimes(1);
    expect(state.errorNoticeByThread[TID]?.decision).toMatchObject({
      textKey: "errors.codes.modelUnavailableNoFallback",
      canRetry: false,
      pausesQueue: true,
    });
    expect(state.errorNoticeByThread[TID]?.report).not.toHaveProperty("fallback_models");
  });
});
