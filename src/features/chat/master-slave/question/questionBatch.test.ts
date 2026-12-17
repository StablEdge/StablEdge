import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BatchAnswerItem,
  KnownBatchAnswerItemResult,
  KnownThreadQuestion,
  ThreadQuestionList,
} from "./questionApi";

const answerQuestionsBatch = vi.fn(
  (_items: BatchAnswerItem[]): Promise<KnownBatchAnswerItemResult[]> => Promise.resolve([]),
);
const listQuestions = vi.fn(
  (_masterId: string): Promise<ThreadQuestionList> =>
    Promise.resolve({ questions: [], pending_count: 0 }),
);
vi.mock("./questionApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./questionApi")>();
  return {
    ...actual,
    answerQuestionsBatch: (items: BatchAnswerItem[]) => answerQuestionsBatch(items),
    listQuestions: (masterId: string) => listQuestions(masterId),
  };
});
const card = { threadId: "m", cardId: "ask-1", segment: { id: "seg" } };
const waitingCardOf = vi.fn((_question: KnownThreadQuestion): typeof card | null => null);
const handOffToCard = vi.fn((..._args: unknown[]) => Promise.resolve(true));
vi.mock("./cardHandoff", () => ({
  waitingCardOf: (question: KnownThreadQuestion) => waitingCardOf(question),
  handOffToCard: (...args: unknown[]) => handOffToCard(...args),
}));
vi.mock("./questionAnswerDeliverer", () => ({ ensureQuestionDelivery: () => undefined }));

const { useQuestionStore } = await import("./questionStore");
const { batchCandidates, batchPreview, resetQuestionBatchForTests, useQuestionBatchStore } =
  await import("./questionBatch");
const { makeMirror, makeQuestion } = await import("./questionTestFixtures");
const { THREAD_QUESTION_BATCH_MAX } = await import("./questionApi");
const { CommandError } = await import("../../../../platform/invoke");
const { QUESTION_BATCH_SUMMARY_MS } = await import("./mirrorConstants");

const q1 = makeQuestion({ id: "q1", no: 1 });
const q2 = makeQuestion({ id: "q2", no: 2, source_kind: "agent_card", via_card_id: "ask-1" });
const q3 = makeQuestion({ id: "q3", no: 3, answer_to_thread_id: "s" });

/** 只给 `filled` 里的问题写草稿：填了就算进批量，不再有勾选。 */
function seed(questions: KnownThreadQuestion[], filled: string[]) {
  const drafts = Object.fromEntries(filled.map((id) => [id, { option: null, text: `答 ${id}` }]));
  useQuestionStore.setState({
    byMaster: { m: { questions, pendingCount: questions.length, loaded: true } },
    drafts,
    notice: null,
  });
}

const filledIds = () => batchCandidates("m").map((c) => c.question.id);

const ok = (question: KnownThreadQuestion): KnownBatchAnswerItemResult => ({
  id: question.id,
  ok: true,
  question: { ...question, status: "answered" },
  code: null,
  message: null,
});
const fail = (id: string, code: string): KnownBatchAnswerItemResult => ({
  id,
  ok: false,
  question: null,
  code,
  message: code,
});

describe("questionBatch", () => {
  beforeEach(() => {
    resetQuestionBatchForTests();
    answerQuestionsBatch.mockReset();
    listQuestions.mockReset();
    waitingCardOf.mockReset();
    waitingCardOf.mockImplementation(() => null);
    handOffToCard.mockClear();
  });

  it("组装 items：handoff 按原卡是否还在等计算，镜像与空草稿不进批次", async () => {
    const mirror = makeMirror();
    seed([q1, q2, mirror], ["q1", "q2"]);
    useQuestionStore.setState((s) => ({
      drafts: { ...s.drafts, [mirror.id]: { option: null, text: "x" } },
    }));
    waitingCardOf.mockImplementation((question) => (question.id === "q2" ? card : null));
    answerQuestionsBatch.mockResolvedValue([ok(q1), ok(q2)]);
    listQuestions.mockResolvedValue({ questions: [], pending_count: 0 });
    await useQuestionBatchStore.getState().submitBatch("m");
    expect(answerQuestionsBatch).toHaveBeenCalledTimes(1);
    expect(answerQuestionsBatch.mock.calls[0][0]).toEqual([
      { id: "q1", answer_text: "答 q1", answer_option: null, base_revision: 1, handoff: false },
      { id: "q2", answer_text: "答 q2", answer_option: null, base_revision: 1, handoff: true },
    ]);
    expect(handOffToCard).toHaveBeenCalledTimes(1);
    expect(handOffToCard.mock.calls[0][0]).toBe(card);
    const state = useQuestionStore.getState();
    expect(state.drafts.q1).toBeUndefined();
    expect(state.drafts.q2).toBeUndefined();
    expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({ ok: 2, failed: 0 });
    await vi.waitFor(() =>
      expect(useQuestionBatchStore.getState().feedback.q2).toEqual({ kind: "handedOff" }),
    );
  });

  it("部分失败：草稿保留；Agent 撤回的不再算已填并给出专门文案，别处改过的仍算已填", async () => {
    seed([q1, q2, q3], ["q1", "q2", "q3"]);
    answerQuestionsBatch.mockResolvedValue([
      ok(q1),
      fail("q2", "QUESTION_STATE_CONFLICT"),
      fail("q3", "QUESTION_STATE_CONFLICT"),
    ]);
    listQuestions.mockResolvedValue({
      questions: [
        { ...q1, status: "answered" },
        { ...q2, status: "void", void_by: "source", void_reason: "不需要了" },
        { ...q3, revision: 2 },
      ],
      pending_count: 1,
    });
    await useQuestionBatchStore.getState().submitBatch("m");
    const store = useQuestionStore.getState();
    expect(store.drafts.q1).toBeUndefined();
    expect(store.drafts.q2?.text).toBe("答 q2");
    expect(store.drafts.q3?.text).toBe("答 q3");
    expect(filledIds()).toEqual(["q3"]);
    const feedback = useQuestionBatchStore.getState().feedback;
    expect(feedback.q2).toEqual({
      kind: "failed",
      messageKey: "masterSlave.question.batch.voidBySource",
      answer: "答 q2",
    });
    expect(feedback.q3).toMatchObject({ messageKey: "masterSlave.question.batch.changed" });
    expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({ ok: 1, failed: 2 });
    expect(handOffToCard).not.toHaveBeenCalled();
  });

  it("用户或系统作废的沿用「已作废」文案", async () => {
    seed([q1], ["q1"]);
    answerQuestionsBatch.mockResolvedValue([fail("q1", "QUESTION_STATE_CONFLICT")]);
    listQuestions.mockResolvedValue({
      questions: [{ ...q1, status: "void", void_by: "user" }],
      pending_count: 0,
    });
    await useQuestionBatchStore.getState().submitBatch("m");
    expect(useQuestionBatchStore.getState().feedback.q1).toMatchObject({
      messageKey: "masterSlave.question.batch.voided",
    });
    expect(filledIds()).toEqual([]);
  });

  /** 比宿主单批上限多一条，全部填好。 */
  function seedOverLimit() {
    const many = Array.from({ length: THREAD_QUESTION_BATCH_MAX + 1 }, (_, i) =>
      makeQuestion({ id: `q${i}`, no: i + 1 }),
    );
    seed(
      many,
      many.map((q) => q.id),
    );
    const okAll = (items: BatchAnswerItem[]) =>
      Promise.resolve(items.map((item) => ok(many.find((q) => q.id === item.id) ?? q1)));
    return { many, okAll };
  }

  it(`超过 ${THREAD_QUESTION_BATCH_MAX} 条时按上限拆批依次提交，结果汇总成一条`, async () => {
    const { many, okAll } = seedOverLimit();
    answerQuestionsBatch.mockImplementation(okAll);
    listQuestions.mockResolvedValue({ questions: [], pending_count: 0 });
    await useQuestionBatchStore.getState().submitBatch("m");
    expect(answerQuestionsBatch).toHaveBeenCalledTimes(2);
    const [first, second] = answerQuestionsBatch.mock.calls.map((call) => call[0]);
    expect(first.map((item) => item.id)).toEqual(
      many.slice(0, THREAD_QUESTION_BATCH_MAX).map((q) => q.id),
    );
    expect(second.map((item) => item.id)).toEqual([many[THREAD_QUESTION_BATCH_MAX].id]);
    expect(useQuestionStore.getState().drafts).toEqual({});
    expect(listQuestions).toHaveBeenCalledTimes(1);
    expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({
      ok: THREAD_QUESTION_BATCH_MAX + 1,
      failed: 0,
    });
  });

  it("第二批整批失败：第一批照算成功，没交上的留在草稿里，汇总常驻等重试", async () => {
    const { many, okAll } = seedOverLimit();
    const last = many[THREAD_QUESTION_BATCH_MAX];
    answerQuestionsBatch
      .mockImplementationOnce(okAll)
      .mockRejectedValueOnce(
        new CommandError({ code: "QUESTION_STORE_FAILED", message: "busy", retryable: true }),
      );
    listQuestions.mockResolvedValue({
      questions: [
        ...many.slice(0, THREAD_QUESTION_BATCH_MAX).map((q) => ({ ...q, status: "answered" })),
        last,
      ],
      pending_count: 1,
    });
    vi.useFakeTimers();
    try {
      await useQuestionBatchStore.getState().submitBatch("m");
      expect(answerQuestionsBatch).toHaveBeenCalledTimes(2);
      const store = useQuestionStore.getState();
      expect(Object.keys(store.drafts)).toEqual([last.id]);
      expect(filledIds()).toEqual([last.id]);
      expect(store.notice?.messageKey).toBe("masterSlave.question.error.storeFailed");
      expect(useQuestionBatchStore.getState().feedback[last.id]).toEqual({
        kind: "failed",
        messageKey: "masterSlave.question.error.storeFailed",
        answer: `答 ${last.id}`,
      });
      expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({
        ok: THREAD_QUESTION_BATCH_MAX,
        failed: 1,
      });
      // 有没交上的：汇总不隐藏，等用户重试。
      vi.advanceTimersByTime(QUESTION_BATCH_SUMMARY_MS);
      expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({
        ok: THREAD_QUESTION_BATCH_MAX,
        failed: 1,
      });
    } finally {
      vi.useRealTimers();
    }

    // 重试只交剩下的那条，成功后汇总换成全部交上。
    answerQuestionsBatch.mockReset();
    answerQuestionsBatch.mockImplementation(okAll);
    listQuestions.mockResolvedValue({ questions: [], pending_count: 0 });
    await useQuestionBatchStore.getState().submitBatch("m");
    expect(answerQuestionsBatch).toHaveBeenCalledTimes(1);
    expect(answerQuestionsBatch.mock.calls[0][0].map((item) => item.id)).toEqual([last.id]);
    expect(useQuestionStore.getState().drafts).toEqual({});
    expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({ ok: 1, failed: 0 });
  });

  it("整批失败：草稿原样保留、仍算已填，给出提示", async () => {
    seed([q1, q3], ["q1", "q3"]);
    answerQuestionsBatch.mockRejectedValue(
      new CommandError({ code: "QUESTION_STORE_FAILED", message: "busy", retryable: true }),
    );
    await useQuestionBatchStore.getState().submitBatch("m");
    const store = useQuestionStore.getState();
    expect(store.drafts.q1?.text).toBe("答 q1");
    expect(filledIds()).toEqual(["q1", "q3"]);
    expect(store.notice?.messageKey).toBe("masterSlave.question.error.storeFailed");
    expect(useQuestionBatchStore.getState().submittingByMaster.m).toBe(false);
    // 一条都没写：不重读列表，汇总显示全部没交上。
    expect(listQuestions).not.toHaveBeenCalled();
    expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({ ok: 0, failed: 2 });
  });

  it("汇总在 QUESTION_BATCH_SUMMARY_MS 后清掉", async () => {
    seed([q1], ["q1"]);
    answerQuestionsBatch.mockResolvedValue([ok(q1)]);
    listQuestions.mockResolvedValue({ questions: [], pending_count: 0 });
    vi.useFakeTimers();
    try {
      await useQuestionBatchStore.getState().submitBatch("m");
      expect(useQuestionBatchStore.getState().summaryByMaster.m).toEqual({ ok: 1, failed: 0 });
      vi.advanceTimersByTime(QUESTION_BATCH_SUMMARY_MS);
      expect(useQuestionBatchStore.getState().summaryByMaster.m).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("填了就算已填：按列表顺序取，没填、只填空白和已回传的不进", () => {
    const done = makeQuestion({ id: "q4", no: 4, status: "delivered" });
    seed([q1, q2, q3, done], ["q3", "q1", "q4"]);
    useQuestionStore.setState((s) => ({
      drafts: { ...s.drafts, q2: { option: null, text: "   " } },
    }));
    expect(filledIds()).toEqual(["q1", "q3"]);
  });

  it("预览按目标对话分段，正文与 composeAnswerBody 一致，转交的编号单列", () => {
    seed([q1, q2, q3], ["q1", "q2", "q3"]);
    waitingCardOf.mockImplementation((question) => (question.id === "q2" ? card : null));
    const sections = batchPreview(batchCandidates("m"));
    expect(sections).toEqual([
      { threadId: "m", body: "Q-1：答 q1", handoffNos: ["Q-2"] },
      { threadId: "s", body: "Q-3：答 q3", handoffNos: [] },
    ]);
  });
});
