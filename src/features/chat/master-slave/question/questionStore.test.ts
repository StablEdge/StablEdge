import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/accountScope")>()),
  requireAccountScopeToken: () => ({ token: "scope" }),
}));
type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();
vi.mock("../../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/listen")>()),
  listenHostEvent: (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));
const ensureQuestionDelivery = vi.fn();
vi.mock("./questionAnswerDeliverer", () => ({
  ensureQuestionDelivery: (...args: unknown[]) => ensureQuestionDelivery(...args),
}));

const waitingCardOf = vi.fn((_question: unknown): unknown => null);
const handOffToCard = vi.fn((..._args: unknown[]) => Promise.resolve(true));
vi.mock("./cardHandoff", () => ({
  waitingCardOf: (question: unknown) => waitingCardOf(question),
  handOffToCard: (...args: unknown[]) => handOffToCard(...args),
}));

const { CMD } = await import("../../../../platform/commands");
const { EVENT } = await import("../../../../platform/events");
const { CommandError } = await import("../../../../platform/invoke");
const { useQuestionStore, startQuestionSync, resetQuestionSyncForTests } =
  await import("./questionStore");
const { QUESTION_ERROR, QUESTION_ERROR_I18N } = await import("./constants");
const { makeQuestion } = await import("./questionTestFixtures");

const listCalls = () => invokeCmd.mock.calls.filter(([name]) => name === CMD.THREAD_QUESTION_LIST);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("questionStore", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    ensureQuestionDelivery.mockReset();
    waitingCardOf.mockReset();
    waitingCardOf.mockReturnValue(null);
    handOffToCard.mockClear();
    handlers.clear();
    resetQuestionSyncForTests();
    useQuestionStore.setState({ byMaster: {}, filterByMaster: {}, drafts: {}, notice: null });
  });

  it("loads a master's list and kicks delivery for answered questions", async () => {
    const answered = makeQuestion({ id: "a", status: "answered", answer_to_thread_id: "m" });
    invokeCmd.mockResolvedValue({ questions: [makeQuestion(), answered], pending_count: 1 });
    await useQuestionStore.getState().load("m");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_QUESTION_LIST, { masterThreadId: "m" });
    expect(useQuestionStore.getState().byMaster.m).toMatchObject({ pendingCount: 1, loaded: true });
    expect(ensureQuestionDelivery).toHaveBeenCalledTimes(1);
    expect(ensureQuestionDelivery).toHaveBeenCalledWith("m");
  });

  it("keeps the draft and refreshes on a revision conflict", async () => {
    const question = makeQuestion();
    useQuestionStore.getState().setDraft(question.id, { option: null, text: "草稿" });
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.THREAD_QUESTION_ANSWER) {
        throw new CommandError({
          code: QUESTION_ERROR.STATE_CONFLICT,
          message: "stale",
          retryable: false,
        });
      }
      return { questions: [question], pending_count: 1 };
    });
    const ok = await useQuestionStore.getState().answer(question, { option: null, text: "草稿" });
    await flush();
    expect(ok).toBe(false);
    expect(useQuestionStore.getState().drafts[question.id]).toEqual({ option: null, text: "草稿" });
    expect(useQuestionStore.getState().notice?.messageKey).toBe(
      QUESTION_ERROR_I18N[QUESTION_ERROR.STATE_CONFLICT],
    );
    expect(listCalls()).toHaveLength(1);
  });

  it("drops the draft once the answer is saved, with base revision and scope token", async () => {
    const question = makeQuestion({ revision: 5 });
    useQuestionStore.getState().setDraft(question.id, { option: "A", text: " 说明 " });
    invokeCmd.mockResolvedValue({ questions: [], pending_count: 0 });
    const ok = await useQuestionStore.getState().answer(question, { option: "A", text: " 说明 " });
    expect(ok).toBe(true);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_QUESTION_ANSWER, {
      id: question.id,
      answerText: "说明",
      answerOption: "A",
      baseRevision: 5,
      scopeToken: { token: "scope" },
    });
    expect(useQuestionStore.getState().drafts[question.id]).toBeUndefined();
  });

  it("hands a table answer to a still-waiting card only after the answer command succeeds", async () => {
    const question = makeQuestion({ source_kind: "agent_card" });
    const target = { threadId: "m", cardId: "ask-1" };
    waitingCardOf.mockReturnValue(target);
    invokeCmd.mockResolvedValue({ questions: [], pending_count: 0 });
    expect(await useQuestionStore.getState().answer(question, { option: "A", text: "好" })).toBe(
      true,
    );
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_QUESTION_ANSWER, expect.anything());
    expect(handOffToCard).toHaveBeenCalledWith(target, "A", "好", expect.any(Number));

    handOffToCard.mockClear();
    invokeCmd.mockRejectedValueOnce(new Error("boom"));
    expect(await useQuestionStore.getState().answer(question, { option: null, text: "好" })).toBe(
      false,
    );
    expect(handOffToCard).not.toHaveBeenCalled();
  });

  it("retries a failed delivery by re-answering with the same revision", async () => {
    const question = makeQuestion({ status: "answered", answer_text: "好", revision: 3 });
    invokeCmd.mockResolvedValue({ questions: [], pending_count: 0 });
    await useQuestionStore.getState().retry(question);
    expect(invokeCmd).toHaveBeenCalledWith(
      CMD.THREAD_QUESTION_ANSWER,
      expect.objectContaining({ id: question.id, answerText: "好", baseRevision: 3 }),
    );
  });

  it("reloads loaded masters on change and only records pending count for others", async () => {
    invokeCmd.mockResolvedValue({ questions: [], pending_count: 0 });
    await useQuestionStore.getState().load("m");
    const stop = startQuestionSync();
    await flush();
    const handler = handlers.get(EVENT.HOST.THREAD_QUESTION_CHANGED);
    handler?.({ payload: { master_thread_id: "m", question_ids: ["a"], pending_count: 2 } });
    handler?.({ payload: { master_thread_id: "other", question_ids: ["b"], pending_count: 4 } });
    await flush();
    expect(listCalls()).toHaveLength(2);
    expect(useQuestionStore.getState().byMaster.other).toMatchObject({
      pendingCount: 4,
      loaded: false,
    });
    stop();
  });
});
