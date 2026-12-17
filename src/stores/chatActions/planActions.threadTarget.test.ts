import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

import type { ChatState } from "../chatState";
import type { StoredPlan } from "../../entities/chat/types";
import { createSegment } from "../renderTurns";
import { createPlanActions } from "./planActions";
import { PLAN_EXECUTE_FALLBACK_REQUEST } from "../../entities/chat/planConstants";

const PLAN: StoredPlan = { plan_id: "p1", title: "t", summary: "s", todos: [] };

function setup() {
  const sendMessage = vi.fn();
  const state = {
    activeThreadId: "thread-viewing",
    segmentsByThread: {
      "thread-plan": [createSegment("thread-plan", "turn-plan", 1, "assistant", "plan", "")],
    },
    renderPagesByThread: {},
    sendMessage,
  } as Partial<ChatState> as ChatState;
  const actions = createPlanActions(vi.fn(), () => state);
  state.updatePlanStatus = actions.updatePlanStatus;
  return { actions, sendMessage };
}

describe("plan actions target the plan's own thread", () => {
  it("sends into the thread that owns the turn, not the active tab", () => {
    const { actions, sendMessage } = setup();
    actions.executePlan("turn-plan", PLAN, undefined, null);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thread-plan" }));
  });

  it("refuses to fall back to the active tab when the turn is unknown", () => {
    const { actions, sendMessage } = setup();
    actions.executePlan("turn-missing", PLAN, undefined, null);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("honours an explicit threadId", () => {
    const { actions, sendMessage } = setup();
    actions.executePlan("turn-missing", PLAN, undefined, "thread-explicit");
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "thread-explicit" }),
    );
  });

  it("carries plan_context and answered questions on the single execute entry", () => {
    const { actions, sendMessage } = setup();
    actions.executePlan("turn-plan", PLAN, { q: "a" }, null);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        chatMode: "agent",
        content: PLAN_EXECUTE_FALLBACK_REQUEST,
        planContext: expect.objectContaining({ plan_id: "p1", answered_questions: { q: "a" } }),
      }),
    );
  });
});
