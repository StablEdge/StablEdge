/**
 * 界面崩溃整页重载后接回宿主在途流：接管之后补一次完整水合，内存与库合并、补存没落盘的段；
 * 水合失败时对话上挂「有未落盘内容」的错误条；未水合对话保存被拦时日志只记一次、也挂提示。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { CMD } from "../../platform/commands";
import { SSE_AGENT_EVENT, SSE_STREAM_ID_FIELD } from "../../platform/events";
import { installAccountScopeToken } from "../../platform/accountScope";
import { logger } from "../../platform/log";
import { THREAD_SAVE_ERROR_CODE } from "../../features/chat/render-window/pageContract";
import { useChatStore } from "../chatStore";
import { createSegment } from "../renderTurns";
import { isThreadHydrated, resetThreadHydration } from "../chatHydrationGate";
import {
  hasPendingThreadSave,
  resetChatPersistenceForTest,
  saveThreadNow,
  scheduleSave,
} from "../chatPersistence";
import { flushStreamText } from "../streamHandlers/streamTextBuffer";
import { recoverHostActiveStreams, resetStreamBindings } from "./streamRecovery";
import { resetThreadHydrationFlights } from "./threadHydrateAction";

type HostEventHandler = (event: { payload: unknown }) => void;

const invokeCmdMock = vi.hoisted(() => vi.fn());
const hostListeners = vi.hoisted(() => [] as HostEventHandler[]);

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn((...args: [string, HostEventHandler]) => {
    hostListeners.push(args[1]);
    return Promise.resolve(() => undefined);
  }),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(() => Promise.resolve()) },
}));
vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: vi.fn(() => Promise.resolve(null)),
  SidecarNotReadyError: class extends Error {},
}));

const TID = "recovered-thread";
const STREAM_ID = "stream-recovered";
const ASSISTANT_TURN_ID = "turn-assistant-live";
const LIVE_TEXT = "重载后接着流出的新内容";
const DB_REVISION = 7;
const SAVED_REVISION = DB_REVISION + 1;
/** 防抖保存（500ms）加水合读库的余量。 */
const SAVE_WAIT_MS = 3_000;
const BLOCKED_SAVE_LOG = "blocked partial save";

const history: ChatSegment[] = Array.from({ length: 4 }, (_, index) =>
  createSegment(
    TID,
    `turn-${index + 1}`,
    index + 1,
    index % 2 === 0 ? "user" : "assistant",
    index % 2 === 0 ? "user" : "assistant_final",
    `历史 ${index + 1}`,
  ),
);
const tail = history.slice(-2);

function pageOf(segments: ChatSegment[], hasMore: boolean) {
  return {
    segmentsJson: JSON.stringify(segments),
    hasMore,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments.at(-1)?.seqNo ?? null,
    totalCount: history.length,
    revision: DB_REVISION,
  };
}

/** `loadFull` 决定全量读库（完整水合）的结果。 */
function mockHost(loadFull: () => Promise<string>): void {
  invokeCmdMock.mockImplementation((command: string) => {
    if (command === CMD.AGENT_ACTIVE_STREAMS) {
      return Promise.resolve([
        {
          thread_id: TID,
          stream_id: STREAM_ID,
          assistant_turn_id: ASSISTANT_TURN_ID,
          status: "streaming",
        },
      ]);
    }
    // 尾页之前还有历史：只读尾页的页加载不会顺带水合。
    if (command === CMD.THREAD_MESSAGES_LOAD_PAGE) return Promise.resolve(pageOf(tail, true));
    if (command === CMD.THREAD_MESSAGES_LOAD_CHUNK) {
      return loadFull().then((segmentsJson) => ({
        segmentsJson,
        revision: DB_REVISION,
        totalCount: history.length,
        nextOrd: null,
      }));
    }
    if (command === CMD.THREAD_MESSAGES_SAVE || command === CMD.THREAD_MESSAGES_PATCH) {
      return Promise.resolve(SAVED_REVISION);
    }
    if (command === CMD.AGENT_OUTPUT_LIST) return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
}

function callsOf(command: string): unknown[][] {
  return invokeCmdMock.mock.calls.filter(([name]) => name === command);
}

function savedPayloadText(): string {
  return [...callsOf(CMD.THREAD_MESSAGES_SAVE), ...callsOf(CMD.THREAD_MESSAGES_PATCH)]
    .map(([, args]) => JSON.stringify(args))
    .join("\n");
}

function emitLiveToken(): void {
  const frame = {
    type: SSE_AGENT_EVENT.TOKEN,
    [SSE_STREAM_ID_FIELD]: STREAM_ID,
    content: LIVE_TEXT,
  };
  for (const listener of hostListeners) listener({ payload: frame });
  flushStreamText(TID);
}

function blockedSaveLogCount(spy: { mock: { calls: unknown[][] } }): number {
  return spy.mock.calls.filter(([message]) => String(message).includes(BLOCKED_SAVE_LOG)).length;
}

function recover(): Promise<void> {
  return recoverHostActiveStreams(useChatStore.setState, useChatStore.getState);
}

describe("重载后接回在途流：补水合与未落盘提示", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hostListeners.length = 0;
    resetThreadHydration();
    resetThreadHydrationFlights();
    resetChatPersistenceForTest();
    installAccountScopeToken({
      authTenantId: "tenant-a",
      principalKey: "p_test",
      storageTenantKey: "tenant-a",
      storageUserKey: "p_test",
      generation: 1,
    });
    // 整页重载后的 store：只有线程列表，没有任何段，也没有水合记录。
    useChatStore.setState({
      threads: [{ id: TID, title: "Live", createdAt: 1, updatedAt: 1, msgCount: history.length }],
      activeThreadId: TID,
      segmentsByThread: {},
      renderPagesByThread: {},
      hydratedRevisionByThread: {},
      messageLoadStatusByThread: {},
      streamingByThread: {},
      statusTextByThread: {},
      errorNoticeByThread: {},
      modeByThread: {},
      explicitModeByThread: {},
      _loaded: true,
    });
  });

  afterEach(() => {
    flushStreamText(TID);
    resetStreamBindings();
    vi.restoreAllMocks();
  });

  it("水合期间流出的新段先被拦下，水合合并后补存进库，且不挂提示", async () => {
    const errorSpy = vi.spyOn(logger, "error");
    let releaseLoad: (raw: string) => void = () => undefined;
    const fullLoad = new Promise<string>((resolve) => {
      releaseLoad = resolve;
    });
    mockHost(() => fullLoad);

    await recover();
    // 接管照旧：streaming 已登记、监听已接上，全量读库进行中。
    expect(useChatStore.getState().streamingByThread[TID]?.streamId).toBe(STREAM_ID);
    expect(hostListeners).toHaveLength(1);
    await vi.waitFor(() => expect(callsOf(CMD.THREAD_MESSAGES_LOAD_CHUNK)).toHaveLength(1));

    emitLiveToken();
    saveThreadNow(TID, useChatStore.getState().segmentsByThread[TID] ?? []);
    expect(savedPayloadText()).not.toContain(LIVE_TEXT);
    expect(blockedSaveLogCount(errorSpy)).toBe(1);

    releaseLoad(JSON.stringify(history));

    await vi.waitFor(() => expect(isThreadHydrated(TID)).toBe(true));
    await vi.waitFor(() => expect(savedPayloadText()).toContain(LIVE_TEXT), {
      timeout: SAVE_WAIT_MS,
    });
    const state = useChatStore.getState();
    const merged = state.segmentsByThread[TID];
    expect(merged.slice(0, history.length)).toEqual(history);
    expect(merged.at(-1)?.content).toBe(LIVE_TEXT);
    expect(merged.at(-1)?.seqNo).toBe(history.length + 1);
    expect(new Set(merged.map((s) => s.id)).size).toBe(history.length + 1);
    expect(state.errorNoticeByThread[TID]).toBeUndefined();
    expect(state.streamingByThread[TID]?.streamId).toBe(STREAM_ID);
  });

  it("回放尾巴已入库时，放行前撤销局部快照的尾随保存", async () => {
    mockHost(async () => {
      useChatStore.setState({ segmentsByThread: { [TID]: tail } });
      scheduleSave(TID, tail);
      return JSON.stringify(history);
    });
    await useChatStore.getState().ensureThreadHydrated(TID);
    expect(isThreadHydrated(TID)).toBe(true);
    expect(useChatStore.getState().segmentsByThread[TID]).toEqual(history);
    expect(hasPendingThreadSave(TID)).toBe(false);
    expect(savedPayloadText()).toBe("");
  });

  it("水合之后继续流出的新段直接落盘", async () => {
    mockHost(() => Promise.resolve(JSON.stringify(history)));

    await recover();
    await vi.waitFor(() => expect(isThreadHydrated(TID)).toBe(true));

    emitLiveToken();

    await vi.waitFor(() => expect(savedPayloadText()).toContain(LIVE_TEXT), {
      timeout: SAVE_WAIT_MS,
    });
    expect(useChatStore.getState().errorNoticeByThread[TID]).toBeUndefined();
  });

  it("水合失败时挂「有未落盘内容」的错误条，接管不受影响", async () => {
    mockHost(() => Promise.reject(new Error("disk busy")));

    await recover();

    await vi.waitFor(() =>
      expect(useChatStore.getState().errorNoticeByThread[TID]?.detail.code).toBe(
        THREAD_SAVE_ERROR_CODE,
      ),
    );
    const state = useChatStore.getState();
    expect(state.errorNoticeByThread[TID]?.decision.textKey).toBe("errors.codes.threadSaveFailed");
    expect(isThreadHydrated(TID)).toBe(false);
    expect(state.streamingByThread[TID]?.streamId).toBe(STREAM_ID);
    expect(hostListeners).toHaveLength(1);
  });

  it("未水合对话的保存被拦：日志每个对话只记一次，并挂未落盘提示", () => {
    const errorSpy = vi.spyOn(logger, "error");
    const segments = [...tail];
    const storeChanged = vi.fn();
    const unsubscribe = useChatStore.subscribe(storeChanged);

    saveThreadNow(TID, segments);
    saveThreadNow(TID, segments);
    saveThreadNow(TID, segments);
    unsubscribe();

    expect(blockedSaveLogCount(errorSpy)).toBe(1);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(0);
    expect(useChatStore.getState().errorNoticeByThread[TID]?.detail.code).toBe(
      THREAD_SAVE_ERROR_CODE,
    );
    // 提示已挂着时再被拦不再通知订阅方（流式期间每个节流窗口都会被拦一次）。
    expect(storeChanged).toHaveBeenCalledTimes(1);
  });
});
