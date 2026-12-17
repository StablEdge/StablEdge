import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), settleCardAnswer: vi.fn() }));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../features/chat/master-slave/question/cardSettled", () => ({
  settleCardAnswer: mocks.settleCardAnswer,
}));
vi.mock("../chatPersistence", () => ({ scheduleSave: vi.fn() }));

import type { ChatState } from "../chatState";
import { createSegment } from "../renderTurns";
import { createHitlActions } from "./hitlActions";

const ANSWER = JSON.stringify({ answers: [{ question_id: "a", selected: ["A"], free_text: "" }] });

function chatState(): ChatState {
  return {
    activeThreadId: "thread-card",
    segmentsByThread: {
      "thread-card": [
        createSegment("thread-card", "turn-b", 1, "assistant", "ask_question", "", {
          metadata: { questionId: "card-1" },
        }),
      ],
    },
    renderPagesByThread: {},
    ensureThreadHydrated: vi.fn(async () => undefined),
  } as Partial<ChatState> as ChatState;
}

/** 让 set 真正改到 state 上，回写时能读到更新后的段。 */
function actionsOn(state: ChatState) {
  const set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) =>
    Object.assign(state, typeof partial === "function" ? partial(state) : partial);
  return createHitlActions(set, () => state);
}

describe("卡上作答后回写待确定表", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("卡片收下回答：回写一次", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: true });
    const state = chatState();
    await actionsOn(state).submitQuestionAnswer("card-1", ANSWER, "thread-card");
    expect(mocks.settleCardAnswer).toHaveBeenCalledTimes(1);
    expect(mocks.settleCardAnswer).toHaveBeenCalledWith(
      state.segmentsByThread["thread-card"],
      "card-1",
      ANSWER,
    );
  });

  it("卡片已失效、回答转成新消息发出：同样回写", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: false });
    const state = chatState();
    await actionsOn(state).submitQuestionAnswer("card-1", ANSWER, "thread-card", () => true);
    expect(mocks.settleCardAnswer).toHaveBeenCalledWith(expect.any(Array), "card-1", ANSWER);
  });

  it("卡片已失效且没有转发（或提交抛错）：不回写，记录留在表里待答", async () => {
    mocks.invokeCmd.mockResolvedValue({ success: false });
    await actionsOn(chatState()).submitQuestionAnswer("card-1", ANSWER, "thread-card", () => false);
    await actionsOn(chatState()).submitQuestionAnswer("card-1", ANSWER, "thread-card");
    mocks.invokeCmd.mockRejectedValue(new Error("sidecar restarting"));
    await actionsOn(chatState()).submitQuestionAnswer("card-1", ANSWER, "thread-card");
    expect(mocks.settleCardAnswer).not.toHaveBeenCalled();
  });
});
