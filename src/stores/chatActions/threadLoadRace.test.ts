import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { installAccountScopeToken } from "../../platform/accountScope";
import { resetThreadHydration } from "../chatHydrationGate";
import { resetChatPersistenceForTest } from "../chatPersistence";
import { useChatStore } from "../chatStore";
import { createSegment } from "../renderTurnsSegments";
import { resetThreadLoadFlights } from "./threadLoadAction";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd: invoke }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(async () => () => undefined),
  listenUiEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../api/client", () => ({
  apiClient: { ensureFreshToken: vi.fn(async () => undefined) },
}));
vi.mock("../../platform/sidecar", () => ({
  sidecarFetch: vi.fn(async () => null),
  SidecarNotReadyError: class extends Error {},
}));

const id = "load-race";
const early = createSegment(id, "early", 1, "user", "user", "earlier");
const tail = createSegment(id, "tail", 2, "user", "user", "tail");
const page = {
  segments: [tail],
  minSeqNo: 2,
  maxSeqNo: 2,
  hasMoreBefore: true,
  loadingEarlier: false,
  revision: 7,
  totalCount: 2,
};
const reply = {
  segmentsJson: JSON.stringify([tail]),
  minSeqNo: 2,
  maxSeqNo: 2,
  revision: 7,
  totalCount: 2,
  hasMore: true,
};
const store = useChatStore;

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) =>
    command === CMD.AGENT_OUTPUT_LIST ? [] : undefined,
  );
  resetThreadLoadFlights();
  resetThreadHydration();
  resetChatPersistenceForTest();
  installAccountScopeToken({
    authTenantId: "test",
    storageTenantKey: "test",
    storageUserKey: "p_test",
    principalKey: "p_test",
    generation: 1,
  });
  store.setState({
    threads: [{ id, title: "history", createdAt: 1, updatedAt: 1, msgCount: 2 }],
    renderPagesByThread: { [id]: page },
    segmentsByThread: {},
    hydratedRevisionByThread: {},
    streamingByThread: {},
    messageLoadStatusByThread: {},
    subagentTabs: {},
  });
});

describe("历史切换与翻页的迟到响应", () => {
  it("同一对话复用在途尾页，不缩回已经前翻的页", async () => {
    invoke.mockResolvedValueOnce(reply);
    const a = store.getState().loadMessages(id);
    const again = store.getState().loadMessages(id);
    const expanded = { ...page, segments: [early, tail], minSeqNo: 1, hasMoreBefore: false };
    store.setState({ renderPagesByThread: { [id]: expanded } });
    await Promise.all([a, again]);
    expect(store.getState().renderPagesByThread[id]).toBe(expanded);
    expect(invoke.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_LOAD_PAGE)).toHaveLength(
      1,
    );
  });

  it("版本冲突且重读失败后仍可再次翻页，保留未确认落盘的内存", async () => {
    const local = [{ ...tail, content: "not saved" }];
    store.setState({ segmentsByThread: { [id]: local } });
    invoke
      .mockResolvedValueOnce({ ...reply, revision: 8 })
      .mockRejectedValueOnce(new Error("read"));
    await store.getState().loadEarlierMessages(id);
    expect(store.getState().renderPagesByThread[id]).toBe(page);
    expect(store.getState().segmentsByThread[id]).toBe(local);
    expect(store.getState().messageLoadStatusByThread[id]).toBe("failed");
    invoke.mockResolvedValueOnce({
      ...reply,
      segmentsJson: JSON.stringify([early]),
      minSeqNo: 1,
      maxSeqNo: 1,
      hasMore: false,
    });
    await store.getState().loadEarlierMessages(id);
    expect(store.getState().renderPagesByThread[id].segments.map((s) => s.id)).toEqual([
      early.id,
      tail.id,
    ]);
  });

  it("旧翻页失败不能重置新请求的标志", async () => {
    invoke.mockRejectedValueOnce(new Error("old request"));
    const pending = store.getState().loadEarlierMessages(id);
    const next = { ...page, revision: 8, loadingEarlier: true };
    store.setState({ renderPagesByThread: { [id]: next } });
    await pending;
    expect(store.getState().renderPagesByThread[id]).toBe(next);
  });
});
