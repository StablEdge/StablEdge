import { describe, expect, it, vi } from "vitest";
import {
  QUESTION_SOURCE_FIELD,
  QUESTION_SOURCE_KIND,
  QUESTION_SOURCE_META_KEY,
} from "../../entities/chat/questionSource";
import type { ChatState } from "../chatState";
import { buildRenderTurns } from "../renderTurns";
import { handleAskUserQuestion } from "./streamMisc";
import { handleWorkerQuestionsDone } from "./streamQuestionSource";
import type { StreamContext } from "./streamSegments";

vi.mock("./streamNotifications", () => ({ notifyPendingQuestion: vi.fn() }));

function createCtx() {
  const state = { segmentsByThread: {} } as Partial<ChatState> as ChatState;
  const ctx: StreamContext = {
    threadId: "thread-1",
    assistantTurnId: "turn-1",
    get: () => state,
    set: (updater) => {
      Object.assign(state, typeof updater === "function" ? updater(state) : updater);
    },
    scheduleSave: vi.fn(),
  };
  return { state, ctx };
}

function ask(ctx: StreamContext, questionId: string, workerId?: string, name = "researcher") {
  handleAskUserQuestion(
    {
      question_id: questionId,
      question: `问题 ${questionId}`,
      options: [{ label: "好" }],
      ...(workerId
        ? {
            [QUESTION_SOURCE_FIELD.WORKER_ID]: workerId,
            [QUESTION_SOURCE_FIELD.NAME]: name,
            [QUESTION_SOURCE_FIELD.KIND]: QUESTION_SOURCE_KIND.SUBAGENT,
          }
        : {}),
    },
    ctx,
  );
}

function metaOf(state: ChatState, questionId: string) {
  return state.segmentsByThread["thread-1"].find((seg) => seg.metadata?.questionId === questionId)
    ?.metadata;
}

describe("子代理提问卡的来源", () => {
  it("把来源记进卡片 metadata，并投影到渲染段", () => {
    const { state, ctx } = createCtx();
    ask(ctx, "q-sub", "call-1");
    ask(ctx, "q-main");

    expect(metaOf(state, "q-sub")?.[QUESTION_SOURCE_META_KEY]).toEqual({
      workerId: "call-1",
      name: "researcher",
      kind: QUESTION_SOURCE_KIND.SUBAGENT,
    });
    expect(metaOf(state, "q-main")?.[QUESTION_SOURCE_META_KEY]).toBeUndefined();

    const parts = buildRenderTurns(state.segmentsByThread["thread-1"]).flatMap((turn) =>
      turn.parts.filter((part) => part.type === "ask_question"),
    );
    expect(
      parts.map((part) => (part.type === "ask_question" ? part.source?.workerId : null)),
    ).toEqual(["call-1", undefined]);
  });

  it("worker_done 只撤该 worker 名下没答的卡", () => {
    const { state, ctx } = createCtx();
    ask(ctx, "q-mine", "call-1");
    ask(ctx, "q-answered", "call-1");
    ask(ctx, "q-other", "call-2");
    ask(ctx, "q-main");
    ctx.set((s) => ({
      segmentsByThread: {
        "thread-1": s.segmentsByThread["thread-1"].map((seg) =>
          seg.metadata?.questionId === "q-answered"
            ? { ...seg, metadata: { ...seg.metadata, answer: "好" } }
            : seg,
        ),
      },
    }));

    expect(handleWorkerQuestionsDone({ worker_id: "call-1", success: true }, ctx)).toBe(1);

    expect(metaOf(state, "q-mine")?.answerExpired).toBe(true);
    expect(metaOf(state, "q-answered")?.answerExpired).toBeUndefined();
    expect(metaOf(state, "q-answered")?.answer).toBe("好");
    expect(metaOf(state, "q-other")?.answerExpired).toBeUndefined();
    expect(metaOf(state, "q-main")?.answerExpired).toBeUndefined();
  });

  it("没有 worker_id 的 worker_done 不动任何卡", () => {
    const { state, ctx } = createCtx();
    ask(ctx, "q-main");
    expect(handleWorkerQuestionsDone({ success: true }, ctx)).toBe(0);
    expect(metaOf(state, "q-main")?.answerExpired).toBeUndefined();
  });
});
