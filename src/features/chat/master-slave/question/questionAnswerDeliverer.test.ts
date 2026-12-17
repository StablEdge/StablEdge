import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../../../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/accountScope")>()),
  requireAccountScopeToken: () => ({ token: "scope" }),
}));
vi.mock("../../../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../stores/chatPersistence")>()),
  scheduleSave: vi.fn(),
}));
type Handler = (event: { payload: { thread_id: string } }) => void;
const handlers = new Map<string, Handler>();
vi.mock("../../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/listen")>()),
  listenHostEvent: (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));

const { useChatStore } = await import("../../../../stores/chatStore");
const { useThreadLinkStore } = await import("../threadLinkStore");
const { CMD } = await import("../../../../platform/commands");
const { EVENT } = await import("../../../../platform/events");
const {
  PEER_BUSY_RETRY_MS,
  PEER_ERROR_RETRY_MS,
  PEER_MAX_CONSECUTIVE_ERRORS,
  PEER_SAVE_TIMEOUT_MS,
  PEER_STREAM_ACTIVE_RETRY_MS,
} = await import("../../../peer-inbox/constants");
const { SEND_REJECT_REASON } = await import("../../../../entities/chat/segmentTypes");
const { QUESTION_ANSWER_SYSTEM_ORIGIN } = await import("./questionApi");
const { QUESTION_NO_PREFIX, QUESTION_SETTLE_ERROR } = await import("./constants");
const { ensureQuestionDelivery, installQuestionAnswerDeliverer, resetQuestionDeliveryForTests } =
  await import("./questionAnswerDeliverer");
const { makeMirror, makeQuestion } = await import("./questionTestFixtures");

const THREAD = "m";
const SCOPE = { token: "scope" };
const answered = makeQuestion({ status: "answered", no: 6, answer_option: "同时发" });
const CLAIM = { claim_id: "qc1", thread_id: THREAD, lease_until_ms: 1, questions: [answered] };

const claimCalls = () => invokeCmd.mock.calls.filter(([n]) => n === CMD.THREAD_QUESTION_CLAIM);
const settleCalls = () =>
  invokeCmd.mock.calls.filter(([n]) => n === CMD.THREAD_QUESTION_SETTLE).map(([, a]) => a);
const thread = (id: string) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 });

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5));
}

/** 认领总返回同一份（直到送达一次）。 */
function claimUntilDelivered() {
  invokeCmd.mockImplementation(async (cmd: string, args: { delivered?: boolean }) => {
    if (cmd === CMD.THREAD_QUESTION_CLAIM) {
      return settleCalls().some((a) => (a as { delivered: boolean }).delivered) ? null : CLAIM;
    }
    if (cmd === CMD.THREAD_QUESTION_SETTLE) return args.delivered ? null : null;
    return null;
  });
}

describe("question answer deliverer", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    invokeCmd.mockReset();
    sendMessage.mockReset();
    handlers.clear();
    resetQuestionDeliveryForTests();
    useChatStore.setState({
      threads: [thread(THREAD)],
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: { [THREAD]: "agent" },
      sendMessage,
      refreshThreadList: vi.fn(async () => undefined),
    });
    useThreadLinkStore.setState({ groups: {}, loaded: false });
  });

  afterEach(() => vi.useRealTimers());

  it("sends a question_answer turn and settles with the saved segment id", async () => {
    claimUntilDelivered();
    ensureQuestionDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    const options = sendMessage.mock.calls[0][0];
    expect(options).toMatchObject({
      threadId: THREAD,
      content: `${QUESTION_NO_PREFIX}6：同时发`,
      systemOrigin: QUESTION_ANSWER_SYSTEM_ORIGIN,
      questionAnswers: [expect.objectContaining({ id: answered.id, no: `${QUESTION_NO_PREFIX}6` })],
    });
    options.onUserSegmentSaved("seg-m-9");
    await waitFor(() => claimCalls().length >= 2);
    expect(settleCalls()).toEqual([
      { claimId: "qc1", delivered: true, segmentId: "seg-m-9", scopeToken: SCOPE },
    ]);
  });

  it("一次认领到的批量回答合成一条消息，卡片镜像不进回传正文", async () => {
    const second = makeQuestion({ id: "tq_2", status: "answered", no: 7, answer_text: "带上" });
    const mirror = makeMirror({ status: "answered" });
    const batch = { ...CLAIM, questions: [answered, second, mirror] };
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd !== CMD.THREAD_QUESTION_CLAIM) return null;
      return settleCalls().length > 0 ? null : batch;
    });
    ensureQuestionDelivery(THREAD);
    await waitFor(() => sendMessage.mock.calls.length > 0);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const options = sendMessage.mock.calls[0][0];
    expect(options.content).toBe(`${QUESTION_NO_PREFIX}6：同时发\n\n${QUESTION_NO_PREFIX}7：带上`);
    expect(options.questionAnswers.map((ref: { id: string }) => ref.id)).toEqual([
      answered.id,
      "tq_2",
    ]);
  });

  it("does not claim while the thread is busy", async () => {
    vi.useFakeTimers();
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t", streamId: "s" } } });
    claimUntilDelivered();
    ensureQuestionDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_BUSY_RETRY_MS * 3);
    expect(claimCalls()).toHaveLength(0);
  });

  it("soft-releases on a busy rejection without counting it as a failure", async () => {
    vi.useFakeTimers();
    claimUntilDelivered();
    sendMessage.mockImplementation((o: { onRejected?: (r?: string) => void }) =>
      o.onRejected?.(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE),
    );
    ensureQuestionDelivery(THREAD);
    // 软释放后按「活动流」兜底间隔重投（没有 agent_thread_idle 事件时）。
    await vi.advanceTimersByTimeAsync(
      PEER_STREAM_ACTIVE_RETRY_MS * (PEER_MAX_CONSECUTIVE_ERRORS + 2),
    );
    const settles = settleCalls();
    expect(settles.length).toBeGreaterThan(PEER_MAX_CONSECUTIVE_ERRORS);
    expect(settles.every((a) => !("error" in (a as object)))).toBe(true);
    expect(settles[0]).toEqual({ claimId: "qc1", delivered: false, scopeToken: SCOPE });
  });

  it("settles real failures with an error and parks after the error limit", async () => {
    vi.useFakeTimers();
    claimUntilDelivered();
    sendMessage.mockImplementation((o: { onRejected?: (r?: string) => void }) => o.onRejected?.());
    ensureQuestionDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_ERROR_RETRY_MS * (PEER_MAX_CONSECUTIVE_ERRORS + 2));
    const settles = settleCalls();
    expect(settles).toHaveLength(PEER_MAX_CONSECUTIVE_ERRORS);
    expect(settles[0]).toMatchObject({ error: QUESTION_SETTLE_ERROR.SEND_REJECTED });
  });

  it("marks a save timeout as a real failure", async () => {
    vi.useFakeTimers();
    claimUntilDelivered();
    ensureQuestionDelivery(THREAD);
    await vi.advanceTimersByTimeAsync(PEER_SAVE_TIMEOUT_MS + 100);
    expect(settleCalls()[0]).toMatchObject({ error: QUESTION_SETTLE_ERROR.SAVE_TIMEOUT });
  });

  it("claims on thread_question_inbox_changed", async () => {
    invokeCmd.mockResolvedValue(null);
    const dispose = installQuestionAnswerDeliverer();
    handlers.get(EVENT.HOST.THREAD_QUESTION_INBOX_CHANGED)?.({ payload: { thread_id: THREAD } });
    await waitFor(() => claimCalls().length > 0);
    expect(claimCalls()[0][1]).toEqual({ threadId: THREAD, scopeToken: SCOPE });
    dispose();
  });

  it("claims for linked threads at startup once links are loaded", async () => {
    invokeCmd.mockResolvedValue(null);
    useChatStore.setState({ threads: [thread(THREAD), thread("s1")] });
    const dispose = installQuestionAnswerDeliverer();
    expect(claimCalls()).toHaveLength(0);
    useThreadLinkStore.setState({
      loaded: true,
      groups: {
        [THREAD]: {
          master_thread_id: THREAD,
          master_workspace_uuid: null,
          cross_workspace: false,
          slaves: [
            {
              thread_id: "s1",
              workspace_uuid: null,
              sort_order: 0,
              created_at_ms: 1,
              cross_workspace: false,
              report_state: null,
              report_seq: 0,
              report_at_ms: null,
            },
          ],
        },
      },
    });
    await waitFor(() => claimCalls().length >= 2);
    expect(claimCalls().map(([, a]) => (a as { threadId: string }).threadId)).toEqual([
      THREAD,
      "s1",
    ]);
    dispose();
  });

  it("claims again when a linked thread turns idle", async () => {
    invokeCmd.mockResolvedValue(null);
    useChatStore.setState({ streamingByThread: { [THREAD]: { turnId: "t", streamId: "s" } } });
    // 启动时还没有组（不触发启动认领），之后才建组：只有忙转闲这一个触发点。
    useThreadLinkStore.setState({ loaded: true, groups: {} });
    const dispose = installQuestionAnswerDeliverer();
    useThreadLinkStore.setState({
      groups: {
        [THREAD]: {
          master_thread_id: THREAD,
          master_workspace_uuid: null,
          cross_workspace: false,
          slaves: [],
        },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    const before = claimCalls().length;
    expect(before).toBe(0);
    useChatStore.setState({ streamingByThread: {} });
    await waitFor(() => claimCalls().length > before);
    expect(claimCalls().length).toBeGreaterThan(before);
    dispose();
  });
});
