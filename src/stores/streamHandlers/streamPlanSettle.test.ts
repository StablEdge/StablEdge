/**
 * 门禁：执行方案那一轮结束后，输入框上方不再残留方案进度条（Plan 模式优化方案 §4.2）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment, StoredPlan } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { buildRenderTurns } from "../renderTurns";
import { getSegmentPlan } from "../planHelpers";
import { findActivePlanPart } from "../../components/Chat/ChatMessageList.logic";
import { handleStreamEnd } from "./streamEnd";
import { handlePlanExecuteStarted } from "./streamPlan";
import type { StreamContext } from "./streamSegments";
import { settlePlanExecution } from "./streamPlanSettle";

vi.mock("./streamNotifications", () => ({
  notifyStreamCompleted: vi.fn(),
  notifyPlanConfirmation: vi.fn(),
}));
vi.mock("../../features/enterprise-skills/enterpriseSkillSync", () => ({
  noteCatalogRevisionHint: vi.fn(),
}));

const TID = "thread-1";
const PLAN_TURN = "turn-plan";
const USER_TURN = "turn-user-exec";
const EXEC_TURN = "turn-exec";

const PLAN: StoredPlan = {
  plan_id: "plan-1",
  title: "Demo",
  summary: "s",
  status: "awaiting_confirmation",
  todos: [
    { id: "todo-1", content: "one", status: "pending" },
    { id: "todo-2", content: "two", status: "pending" },
  ],
};

function planSegment(plan: StoredPlan): ChatSegment {
  return createSegment(TID, PLAN_TURN, 1, "assistant", "plan", "", { metadata: { plan } });
}

function executionRound(plan: StoredPlan): ChatSegment[] {
  return [
    planSegment({ ...plan, status: "executing" }),
    createSegment(TID, USER_TURN, 2, "user", "user", "exec", {
      metadata: { chatMode: "agent", planContext: plan },
    }),
    createSegment(TID, EXEC_TURN, 3, "assistant", "assistant_final", ""),
  ];
}

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [TID]: initial },
    statusTextByThread: {},
    streamingByThread: {},
    completedUnreadThreadIds: [],
    activeThreadId: TID,
    errorNoticeByThread: {},
  } as unknown as ChatState;
  const ctx: StreamContext = {
    threadId: TID,
    assistantTurnId: EXEC_TURN,
    set: (partial) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

function planStatuses(segments: ChatSegment[]): string[] {
  return segments
    .map((segment) => getSegmentPlan(segment)?.status)
    .filter((status): status is string => typeof status === "string");
}

describe("执行轮收尾的方案状态", () => {
  beforeEach(() => vi.clearAllMocks());

  it("done 后写 handed_off，且输入框上方不再停靠方案进度条", () => {
    const { state, ctx } = createCtx(executionRound(PLAN));
    handlePlanExecuteStarted({ plan: PLAN }, ctx);

    expect(findActivePlanPart(buildRenderTurns(state.segmentsByThread[TID]))).toBeNull();
    handleStreamEnd({ type: "done" }, ctx);

    const segments = state.segmentsByThread[TID];
    expect(planStatuses(segments)).toEqual(["handed_off", "handed_off"]);
    expect(findActivePlanPart(buildRenderTurns(segments))).toBeNull();
  });

  it("用户中止的执行轮回退为待确认，卡片可再执行", () => {
    const { state, ctx } = createCtx(executionRound(PLAN));
    handleStreamEnd({ type: "done", reason: "aborted" }, ctx);
    expect(planStatuses(state.segmentsByThread[TID])).toEqual(["awaiting_confirmation"]);
  });

  it("出错的执行轮回退为待确认", () => {
    const { state, ctx } = createCtx(executionRound(PLAN));
    handleStreamEnd({ type: "error", code: "UPSTREAM_DISCONNECT", message: "x" }, ctx);
    expect(planStatuses(state.segmentsByThread[TID])).toEqual(["awaiting_confirmation"]);
  });

  it("harness 方案与已被替代的方案不受影响", () => {
    const harness: StoredPlan = {
      ...PLAN,
      status: "executing",
      harnessResume: {
        schemaVersion: 1,
        planId: PLAN.plan_id,
        revision: 1,
        lifecycle: "active",
        resumable: true,
        interrupted: false,
        currentTodoIndex: 0,
      },
    };
    const segments = executionRound(PLAN);
    segments[0] = planSegment(harness);
    expect(planStatuses(settlePlanExecution(segments, EXEC_TURN, true))).toEqual(["executing"]);

    segments[0] = planSegment({ ...PLAN, status: "superseded" });
    expect(planStatuses(settlePlanExecution(segments, EXEC_TURN, true))).toEqual(["superseded"]);
  });

  it("没有方案的普通轮原样返回", () => {
    const segments = [createSegment(TID, EXEC_TURN, 1, "assistant", "assistant_final", "hi")];
    expect(settlePlanExecution(segments, EXEC_TURN, true)).toBe(segments);
  });
});
