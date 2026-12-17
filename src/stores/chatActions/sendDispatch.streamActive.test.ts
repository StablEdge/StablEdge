import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn() },
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
vi.mock("../chatPersistence", () => ({
  saveThreadNow: vi.fn(),
  scheduleSave: vi.fn(),
}));
vi.mock("./streamRecovery", () => ({
  attachStreamListener: vi.fn(async () => undefined),
  detachStream: vi.fn(),
  requestAbortStream: vi.fn(),
  recoverHostActiveStreams: vi.fn(),
}));

import type { ChatSegment } from "../../entities/chat/types";
import { SEND_REJECT_REASON } from "../../entities/chat/segmentTypes";
import { i18n, initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useModelStore } from "../modelStore";
import { createSendActions } from "./sendActions";
import { STREAM_REGISTRATION_POLL_MS, THREAD_STREAM_ACTIVE_TEXT_KEY } from "./sendConstants";
import { attachStreamListener } from "./streamRecovery";

const MODEL = "chat-model";
const THREAD = "t1";

const streamActive = () =>
  new CommandError({
    code: ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE,
    message: "thread t1 already has active stream old",
    retryable: false,
  });

function setup() {
  const state: any = {
    activeThreadId: THREAD,
    segmentsByThread: { [THREAD]: [] },
    streamingByThread: {},
    statusTextByThread: {},
    errorNoticeByThread: {},
    threads: [{ id: THREAD, title: "existing", createdAt: 1, updatedAt: 1 }],
    createThread: vi.fn(),
  };
  const set = (update: any) => {
    Object.assign(state, typeof update === "function" ? update(state) : update);
  };
  const actions = createSendActions(set, () => state);
  state.sendMessage = actions.sendMessage;
  const segmentsOf = (segType: string): ChatSegment[] =>
    state.segmentsByThread[THREAD].filter((s: ChatSegment) => s.segType === segType);
  return { state, actions, segmentsOf };
}

/** `agent_send_message` 的行为由测试给出；其余命令一律成功、Host 活动流表为空。 */
function hostSend(onSend: () => Promise<unknown>, activeStreams: () => unknown[] = () => []) {
  invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_SEND_MESSAGE) return onSend();
    if (cmd === CMD.AGENT_ACTIVE_STREAMS) return activeStreams();
    return undefined;
  });
}

const sendCalls = () => invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);

describe("dispatch against a stream the Host is still finishing", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    invokeCmd.mockReset();
    vi.mocked(attachStreamListener).mockReset();
    vi.mocked(attachStreamListener).mockResolvedValue(undefined);
    useModelStore.setState({
      models: [{ key: MODEL, label: "Chat", displayName: "Chat" }],
      selectedModelKey: MODEL,
    });
  });

  afterEach(() => vi.useRealTimers());

  it("soft-rejects a programmatic send: withdraws the local turn and reports busy once", async () => {
    hostSend(async () => {
      throw streamActive();
    });
    const { state, actions, segmentsOf } = setup();
    const onRejected = vi.fn();
    const onUserSegmentSaved = vi.fn();

    actions.sendMessage({
      threadId: THREAD,
      content: "结论",
      modelKey: MODEL,
      systemOrigin: "subagent_results",
      onRejected,
      onUserSegmentSaved,
    });
    expect(segmentsOf("user")).toHaveLength(1);

    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(onRejected).toHaveBeenCalledWith(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE);
    expect(onUserSegmentSaved).not.toHaveBeenCalled();
    expect(segmentsOf("user")).toEqual([]);
    expect(segmentsOf("assistant_final")).toEqual([]);
    expect(state.errorNoticeByThread[THREAD]).toBeUndefined();
    expect(state.streamingByThread[THREAD]).toBeUndefined();
  });

  it("leaves another stream's streaming state alone when the send is refused", async () => {
    const recovered = { streamId: "old-stream", turnId: "old-turn" };
    const { state, actions } = setup();
    hostSend(async () => {
      // 发送过程中恢复逻辑把 Host 上那条旧流补回了前端。
      state.streamingByThread = { [THREAD]: recovered };
      throw streamActive();
    });
    const onRejected = vi.fn();

    actions.sendMessage({ threadId: THREAD, content: "来信", modelKey: MODEL, onRejected });

    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(state.streamingByThread[THREAD]).toEqual(recovered);
  });

  it("keeps the user's own message and shows the wrap-up banner for a direct send", async () => {
    hostSend(async () => {
      throw streamActive();
    });
    const { state, actions, segmentsOf } = setup();

    actions.sendMessage({ threadId: THREAD, content: "你好", modelKey: MODEL });

    await vi.waitFor(() => expect(state.errorNoticeByThread[THREAD]).toBeDefined());
    const notice = state.errorNoticeByThread[THREAD];
    expect(notice.decision.textKey).toBe(THREAD_STREAM_ACTIVE_TEXT_KEY);
    expect(i18n.t(`chat:${notice.decision.textKey}`)).toBe("上一轮还在收尾，请稍后重发。");
    expect(segmentsOf("user").map((s) => s.content)).toEqual(["你好"]);
    expect(segmentsOf("assistant_final")).toEqual([]);
    expect(state.streamingByThread[THREAD]).toBeUndefined();
  });

  it("confirms delivery only after the Host has registered the stream", async () => {
    vi.useFakeTimers();
    let registered = false;
    const { state, actions } = setup();
    const ownStream = () => [
      { thread_id: THREAD, stream_id: state.streamingByThread[THREAD]?.streamId },
    ];
    hostSend(
      () => new Promise(() => {}),
      () => (registered ? ownStream() : []),
    );
    const onUserSegmentSaved = vi.fn();
    const onRejected = vi.fn();

    actions.sendMessage({
      threadId: THREAD,
      content: "来信",
      modelKey: MODEL,
      onUserSegmentSaved,
      onRejected,
    });
    await vi.advanceTimersByTimeAsync(STREAM_REGISTRATION_POLL_MS * 3);
    expect(sendCalls()).toHaveLength(1);
    expect(onUserSegmentSaved).not.toHaveBeenCalled();

    registered = true;
    await vi.advanceTimersByTimeAsync(STREAM_REGISTRATION_POLL_MS * 2);
    expect(onUserSegmentSaved).toHaveBeenCalledTimes(1);
    expect(onRejected).not.toHaveBeenCalled();
  });

  it("confirms on the first stream frame, once", async () => {
    let firstFrame: (() => void) | undefined;
    vi.mocked(attachStreamListener).mockImplementationOnce(async (_s, _set, _get, onFirst) => {
      firstFrame = onFirst;
    });
    hostSend(() => new Promise(() => {}));
    const { actions } = setup();
    const onUserSegmentSaved = vi.fn();

    actions.sendMessage({ threadId: THREAD, content: "来信", modelKey: MODEL, onUserSegmentSaved });
    await vi.waitFor(() => expect(sendCalls()).toHaveLength(1));
    expect(onUserSegmentSaved).not.toHaveBeenCalled();
    firstFrame?.();
    firstFrame?.();
    expect(onUserSegmentSaved).toHaveBeenCalledTimes(1);
  });

  it("passes this turn's user segment id when the Host confirms the stream", async () => {
    let firstFrame: (() => void) | undefined;
    vi.mocked(attachStreamListener).mockImplementationOnce(async (_s, _set, _get, onFirst) => {
      firstFrame = onFirst;
    });
    hostSend(() => new Promise(() => {}));
    const { actions, segmentsOf } = setup();
    const onUserSegmentSaved = vi.fn();

    actions.sendMessage({ threadId: THREAD, content: "回答", modelKey: MODEL, onUserSegmentSaved });
    await vi.waitFor(() => expect(sendCalls()).toHaveLength(1));
    firstFrame?.();
    const [userSegment] = segmentsOf("user");
    expect(onUserSegmentSaved).toHaveBeenCalledWith(userSegment.id);
  });

  it("rejects (and withdraws the turn) on other send failures before registration", async () => {
    hostSend(async () => {
      throw new CommandError({ code: "AGENT_OP_FAILED", message: "down", retryable: false });
    });
    const { state, actions, segmentsOf } = setup();
    const onRejected = vi.fn();

    actions.sendMessage({ threadId: THREAD, content: "结论", modelKey: MODEL, onRejected });

    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(onRejected).toHaveBeenCalledWith(undefined, "AGENT_OP_FAILED");
    expect(segmentsOf("user")).toEqual([]);
    expect(state.errorNoticeByThread[THREAD]).toBeDefined();
  });
});
