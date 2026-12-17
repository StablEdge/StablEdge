// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERSIST_KEY } from "../../platform/storage";
import { scopedPersistStorage } from "../../platform/scopedStorage";
import { useChatStore } from "../chatStore";
import { useQueuedMessageStore } from "../queuedMessageStore";
import { useWorkspaceStore } from "../workspaceStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const THREAD = "thread-delete";

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  scopedPersistStorage.forgetHydration();
  invokeCmdMock.mockResolvedValue(undefined);
  useChatStore.setState(useChatStore.getInitialState(), true);
  useChatStore.setState({
    threads: [
      {
        id: THREAD,
        title: THREAD,
        createdAt: 1,
        updatedAt: 1,
        cacheEpoch: 1,
        workspaceUuid: null,
      },
    ],
    activeThreadId: THREAD,
    openTabIds: [THREAD],
    _loaded: true,
  });
  useWorkspaceStore.setState({ syncForThread: vi.fn(() => Promise.resolve()) });
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  await useQueuedMessageStore.persist.rehydrate();
  useQueuedMessageStore.getState().enqueue(THREAD, { content: "delete me" });
});

describe("deleteThread 排队消息生命周期", () => {
  it("删除成功后清除该对话的持久化队列，不影响其它对话", async () => {
    useQueuedMessageStore.getState().enqueue("other", { content: "keep me" });
    await useChatStore.getState().deleteThread(THREAD);

    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toEqual([]);
    expect(useQueuedMessageStore.getState().restoredByThread[THREAD]).toBe(false);
    expect(useQueuedMessageStore.getState().queueByThread.other).toHaveLength(1);
    const stored = JSON.parse(localStorage.getItem(PERSIST_KEY.QUEUED_MESSAGES_V1) ?? "{}");
    expect(stored.state.queueByThread[THREAD]).toBeUndefined();
    expect(stored.state.queueByThread.other).toHaveLength(1);
  });

  it("删除失败时保留内存与持久化队列", async () => {
    invokeCmdMock.mockRejectedValueOnce(new Error("delete failed"));
    await expect(useChatStore.getState().deleteThread(THREAD)).rejects.toThrow("delete failed");

    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toHaveLength(1);
    const stored = JSON.parse(localStorage.getItem(PERSIST_KEY.QUEUED_MESSAGES_V1) ?? "{}");
    expect(stored.state.queueByThread[THREAD]).toHaveLength(1);
  });
});
