/**
 * Plan 卡内修改（Plan 模式优化方案 §5）的门禁：修改后旧卡不可执行。
 *
 * - `plan_done.supersedes` 把旧卡置为 `superseded`，`isPlanExecutable` 为 false
 *   （卡片不渲染执行按钮见 `PlanCard.test.tsx`）；
 * - 卡内修改发出的 `plan_context` 带显式 `intent=revise` / `revise_of`，执行轮收尾不把它当执行方案。
 */
import { describe, expect, it, vi } from "vitest";
import { handlePlanDone } from "./streamPlan";
import { settlePlanExecution } from "./streamPlanSettle";
import type { StreamContext } from "./streamSegments";
import type { ChatState } from "../chatState";
import type { ChatSegment, StoredPlan } from "../../entities/chat/types";
import { PLAN_CONTEXT_INTENT, PLAN_STATUS } from "../../entities/chat/planConstants";
import { buildRevisePlanContext, getSegmentPlan, isPlanExecutable } from "../planHelpers";

const THREAD = "thread-1";

const oldPlan: StoredPlan = {
  plan_id: "plan-old",
  title: "Old",
  summary: "",
  status: PLAN_STATUS.AWAITING_CONFIRMATION,
  todos: [{ id: "t1", content: "first", status: "pending" }],
  open_questions: ["Which month?"],
  answered_questions: { "Which month?": "October" },
};

function planSegment(id: string, turnId: string, plan: StoredPlan): ChatSegment {
  return {
    id,
    threadId: THREAD,
    turnId,
    seqNo: 1,
    createdAt: 1000,
    role: "assistant",
    segType: "plan",
    content: "",
    metadata: { plan },
  };
}

function createCtx(initial: ChatSegment[]) {
  const state = {
    segmentsByThread: { [THREAD]: initial },
    statusText: null,
    statusTextByThread: {},
    activeThreadId: THREAD,
  } as Partial<ChatState> as ChatState;
  const set = vi.fn((updater: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    Object.assign(state, typeof updater === "function" ? updater(state) : updater);
  });
  const ctx: StreamContext = {
    threadId: THREAD,
    assistantTurnId: "turn-new",
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

function plansIn(state: ChatState): StoredPlan[] {
  return state.segmentsByThread[THREAD].map((segment) => getSegmentPlan(segment)!);
}

describe("plan_done.supersedes", () => {
  it("marks the old card superseded and not executable", () => {
    const { state, ctx } = createCtx([planSegment("seg-old", "turn-old", oldPlan)]);
    const newPlan: StoredPlan = { ...oldPlan, plan_id: "plan-new", supersedes: "plan-old" };

    handlePlanDone({ plan: newPlan, supersedes: "plan-old" }, ctx);

    const [old, next] = plansIn(state);
    expect(old.status).toBe(PLAN_STATUS.SUPERSEDED);
    expect(isPlanExecutable(old)).toBe(false);
    expect(next.plan_id).toBe("plan-new");
    expect(isPlanExecutable(next)).toBe(true);
  });

  it("leaves other cards alone without supersedes", () => {
    const { state, ctx } = createCtx([planSegment("seg-old", "turn-old", oldPlan)]);
    handlePlanDone({ plan: { ...oldPlan, plan_id: "plan-other" } }, ctx);
    expect(plansIn(state)[0].status).toBe(PLAN_STATUS.AWAITING_CONFIRMATION);
  });
});

describe("buildRevisePlanContext", () => {
  it("adds explicit revise intent and merges card answers", () => {
    const context = buildRevisePlanContext(oldPlan, { "Another?": "Yes" });
    expect(context.intent).toBe(PLAN_CONTEXT_INTENT.REVISE);
    expect(context.revise_of).toBe("plan-old");
    expect(context.answered_questions).toEqual({ "Which month?": "October", "Another?": "Yes" });
  });

  it("a revise turn does not settle the old plan as executed", () => {
    const executing = { ...oldPlan, status: PLAN_STATUS.EXECUTING };
    const userSegment: ChatSegment = {
      ...planSegment("seg-user", "turn-user", executing),
      role: "user",
      segType: "user",
      metadata: { chatMode: "plan", planContext: buildRevisePlanContext(executing) },
    };
    const segments = [planSegment("seg-old", "turn-old", executing), userSegment];
    const settled = settlePlanExecution(segments, "turn-new", true);
    expect(getSegmentPlan(settled[0])?.status).toBe(PLAN_STATUS.EXECUTING);
  });
});
