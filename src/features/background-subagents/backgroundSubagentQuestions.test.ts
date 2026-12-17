import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));
vi.mock("../../stores/streamHandlers/streamNotifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/streamHandlers/streamNotifications")>()),
  notifyPendingQuestion: vi.fn(),
}));

const { useChatStore } = await import("../../stores/chatStore");
const { markThreadHydrated } = await import("../../stores/chatHydrationGate");
const { applyBackgroundEvent } = await import("./backgroundSubagentEvents");
const { QUESTION_SOURCE_FIELD, QUESTION_SOURCE_KIND, QUESTION_SOURCE_META_KEY } =
  await import("../../entities/chat/questionSource");

const THREAD = "thread-bg-question";

function segment(over: Partial<ChatSegment>): ChatSegment {
  return {
    id: `seg-${over.seqNo}`,
    threadId: THREAD,
    turnId: "t1",
    role: "assistant",
    segType: "assistant_final",
    content: "",
    seqNo: 1,
    createdAt: 1,
    ...over,
  } as ChatSegment;
}

function workerGroup(): ChatSegment {
  return segment({
    seqNo: 2,
    segType: "worker_group",
    metadata: {
      workerGroup: {
        workers: [
          { id: "w1", title: "调研", status: "running", parentThreadId: THREAD },
          { id: "w2", title: "核验", status: "running", parentThreadId: THREAD },
        ],
        allDone: false,
      },
    },
  });
}

/** 父对话自己的一张提问卡（没有来源）。 */
const mainQuestion = () =>
  segment({ seqNo: 3, segType: "ask_question", metadata: { questionId: "q-main" } });

function questionEvent(questionId: string, workerId: string) {
  return {
    type: "ask_user_question",
    question_id: questionId,
    question: "用哪个登录态？",
    options: [{ label: "已登录的浏览器" }],
    worker_id: workerId,
    [QUESTION_SOURCE_FIELD.WORKER_ID]: workerId,
    [QUESTION_SOURCE_FIELD.NAME]: "researcher",
    [QUESTION_SOURCE_FIELD.KIND]: QUESTION_SOURCE_KIND.SUBAGENT,
  };
}

const question = (questionId: string) =>
  useChatStore
    .getState()
    .segmentsByThread[
      THREAD
    ].find((seg) => seg.segType === "ask_question" && seg.metadata?.questionId === questionId);

describe("后台子代理的提问卡", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    markThreadHydrated(THREAD);
    useChatStore.setState({
      activeThreadId: THREAD,
      hydratedRevisionByThread: { [THREAD]: 0 },
      segmentsByThread: { [THREAD]: [segment({ seqNo: 1 }), workerGroup(), mainQuestion()] },
    });
  });

  it("轮询到的提问卡落进父对话里子代理卡片所在的回合，并带来源", () => {
    applyBackgroundEvent(THREAD, questionEvent("q-w1", "w1"));
    const card = question("q-w1");
    expect(card?.turnId).toBe("t1");
    expect(card?.metadata?.[QUESTION_SOURCE_META_KEY]).toEqual({
      workerId: "w1",
      name: "researcher",
      kind: QUESTION_SOURCE_KIND.SUBAGENT,
    });
  });

  it("超时后、worker_done 之前用户提交：sidecar 回 success:false，卡片标为过期", async () => {
    applyBackgroundEvent(THREAD, questionEvent("q-w1", "w1"));
    invokeCmd.mockResolvedValue({ success: false });

    await useChatStore.getState().submitQuestionAnswer("q-w1", '{"answers":[]}', THREAD);

    expect(question("q-w1")?.metadata?.answerExpired).toBe(true);
    expect(question("q-w1")?.metadata?.answer).toBeUndefined();
  });

  it("worker_done 只撤该 worker 名下没答的卡，父对话和其他子代理的卡不动", () => {
    applyBackgroundEvent(THREAD, questionEvent("q-w1", "w1"));
    applyBackgroundEvent(THREAD, questionEvent("q-w2", "w2"));

    applyBackgroundEvent(THREAD, {
      type: "worker_done",
      worker_id: "w1",
      success: true,
      answer: "好了",
    });

    expect(question("q-w1")?.metadata?.answerExpired).toBe(true);
    expect(question("q-w2")?.metadata?.answerExpired).toBeUndefined();
    expect(question("q-main")?.metadata?.answerExpired).toBeUndefined();
  });

  it("重复的 worker_done（流里已收过）仍会撤掉之后到的卡", () => {
    const done = { type: "worker_done", worker_id: "w1", success: true, answer: "好了" };
    applyBackgroundEvent(THREAD, done);
    applyBackgroundEvent(THREAD, questionEvent("q-late", "w1"));
    applyBackgroundEvent(THREAD, done);
    expect(question("q-late")?.metadata?.answerExpired).toBe(true);
  });
});
