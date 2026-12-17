import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  retract: vi.fn(),
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../features/desktop-notification/pendingCardNotifications", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../features/desktop-notification/pendingCardNotifications")
  >()),
  retractPendingCardNotification: mocks.retract,
}));

import type { ChatState } from "../chatState";
import type { StoredPlan } from "../../entities/chat/types";
import { createSegment } from "../renderTurns";
import { createHitlActions } from "./hitlActions";
import { createPlanActions } from "./planActions";

const PLAN: StoredPlan = { plan_id: "p1", title: "t", summary: "s", todos: [] };

function chatState(): ChatState {
  return {
    activeThreadId: "thread-viewing",
    segmentsByThread: {
      "thread-card": [
        createSegment("thread-card", "turn-plan", 1, "assistant", "plan", ""),
        createSegment("thread-card", "turn-a", 2, "assistant", "tool_permission", "", {
          metadata: { approvalId: "ap-1", toolName: "file_modify", status: "pending" },
        }),
        createSegment("thread-card", "turn-b", 3, "assistant", "ask_question", "", {
          metadata: { questionId: "q-1" },
        }),
      ],
    },
    renderPagesByThread: {},
    ensureThreadHydrated: vi.fn(async () => undefined),
    sendMessage: vi.fn(),
  } as Partial<ChatState> as ChatState;
}

describe("handled cards retract their persistent system notification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invokeCmd.mockResolvedValue({ success: true });
  });

  it("retracts the approval toast in the card's own thread", async () => {
    const state = chatState();
    await createHitlActions(vi.fn(), () => state).submitToolApproval(
      "ap-1",
      true,
      "file_modify",
      "once",
    );
    expect(mocks.retract).toHaveBeenCalledWith("approval:ap-1", "thread-card");
  });

  it("still retracts when the approval has expired: the card is settled either way", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: false });
    const state = chatState();
    await createHitlActions(vi.fn(), () => state).submitToolApproval(
      "ap-1",
      false,
      "file_modify",
      "once",
    );
    expect(mocks.retract).toHaveBeenCalledWith("approval:ap-1", "thread-card");
  });

  it("retracts the question toast after an answer", async () => {
    const state = chatState();
    await createHitlActions(vi.fn(), () => state).submitQuestionAnswer("q-1", "A");
    expect(mocks.retract).toHaveBeenCalledWith("question:q-1", "thread-card");
  });

  it("does not retract when hydration blocks the submission", async () => {
    const state = chatState();
    state.ensureThreadHydrated = vi.fn(async () => {
      throw new Error("hydrate failed");
    });
    await createHitlActions(vi.fn(), () => state).submitQuestionAnswer("q-1", "A");
    expect(mocks.retract).not.toHaveBeenCalled();
  });

  // 集成分支已合并执行入口（convertPlanToTodo 已移除），只剩 executePlan。
  it.each(["executePlan"] as const)(
    "%s retracts the plan toast keyed by thread and turn",
    (action) => {
      const state = chatState();
      const actions = createPlanActions(vi.fn(), () => state);
      state.updatePlanStatus = actions.updatePlanStatus;
      actions[action]("turn-plan", PLAN, undefined, null);
      expect(mocks.retract).toHaveBeenCalledWith("plan:thread-card:turn-plan", "thread-card");
    },
  );

  it("does not retract a plan whose thread cannot be resolved", () => {
    const state = chatState();
    createPlanActions(vi.fn(), () => state).executePlan("turn-missing", PLAN, undefined, null);
    expect(mocks.retract).not.toHaveBeenCalled();
  });
});
