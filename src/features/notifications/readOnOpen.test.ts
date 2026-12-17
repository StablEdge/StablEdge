/** F14 打开即已读：乐观更新、去重、失败回滚 + 静默重试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READ_ON_OPEN_RETRY_DELAY_MS, READ_ON_OPEN_RETRY_LIMIT } from "./constants";
import { useNotificationStore, type NotificationEntry } from "./notificationStore";
import { readOnOpen, resetReadOnOpenForTest } from "./readOnOpen";

function entry(id: string, read = false): NotificationEntry {
  return {
    ...{ id, kind: "k", category: "info", title: `t-${id}`, body: "", source: null },
    ...{ created_at: null, updated_at: null, expires_at: null, state: "pending" },
    ...{ read_at: read ? "x" : null, dismissed_at: null, revision: 1, deleted: false },
    payload: null,
    actions: [],
    resolution: null,
  };
}

const markRead = vi.fn<(ids: string[], options?: { silent?: boolean }) => Promise<boolean>>();
const initial = useNotificationStore.getState();

beforeEach(() => {
  resetReadOnOpenForTest();
  markRead.mockReset();
  useNotificationStore.setState(initial, true);
  useNotificationStore.setState({
    items: [entry("a"), entry("b"), entry("r", true)],
    unreadCount: 2,
    loaded: true,
    markRead,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function unreadOf(id: string): boolean {
  return useNotificationStore.getState().items.find((item) => item.id === id)?.read_at === null;
}

describe("readOnOpen", () => {
  it("sends one silent request for unread ids only and updates the badge optimistically", async () => {
    let resolve: (ok: boolean) => void = () => undefined;
    markRead.mockImplementation(() => new Promise((r) => (resolve = r)));
    const done = readOnOpen(["a", "r", "a", ""]);
    expect(markRead).toHaveBeenCalledOnce();
    expect(markRead).toHaveBeenCalledWith(["a"], { silent: true });
    expect(useNotificationStore.getState().unreadCount).toBe(1);
    expect(unreadOf("a")).toBe(false);
    resolve(true);
    expect(await done).toBe(true);
  });

  it("does not resend an id that is in flight; the second caller shares the result", async () => {
    let resolve: (ok: boolean) => void = () => undefined;
    markRead.mockImplementation(() => new Promise((r) => (resolve = r)));
    const first = readOnOpen(["a"]);
    // 乐观值已写入；即使有人把它改回未读（快照覆盖），飞行中也不重复发。
    useNotificationStore.setState({ items: [entry("a"), entry("b")] });
    const second = readOnOpen(["a"]);
    expect(markRead).toHaveBeenCalledOnce();
    resolve(true);
    expect(await Promise.all([first, second])).toEqual([true, true]);
  });

  it("skips already-read ids without a request", async () => {
    expect(await readOnOpen(["r"])).toBe(true);
    expect(markRead).not.toHaveBeenCalled();
  });

  it("rolls back on failure, retries silently once after the delay, then marks read", async () => {
    vi.useFakeTimers();
    markRead.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await readOnOpen(["a"])).toBe(false);
    expect(unreadOf("a")).toBe(true);
    expect(useNotificationStore.getState().unreadCount).toBe(2);
    expect(useNotificationStore.getState().lastErrorCode).toBeNull();
    expect(markRead).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(READ_ON_OPEN_RETRY_DELAY_MS);
    expect(markRead).toHaveBeenCalledTimes(2);
    expect(markRead).toHaveBeenLastCalledWith(["a"], { silent: true });
    expect(unreadOf("a")).toBe(false);
    expect(useNotificationStore.getState().unreadCount).toBe(1);
  });

  it("stays unread after the retry also fails, without more requests", async () => {
    vi.useFakeTimers();
    markRead.mockResolvedValue(false);
    await readOnOpen(["a", "b"]);
    await vi.advanceTimersByTimeAsync(READ_ON_OPEN_RETRY_DELAY_MS * (READ_ON_OPEN_RETRY_LIMIT + 2));
    expect(markRead).toHaveBeenCalledTimes(1 + READ_ON_OPEN_RETRY_LIMIT);
    expect(unreadOf("a")).toBe(true);
    expect(unreadOf("b")).toBe(true);
    expect(useNotificationStore.getState().unreadCount).toBe(2);
    expect(useNotificationStore.getState().lastErrorCode).toBeNull();
    expect(useNotificationStore.getState().busy).toBe(false);
  });

  it("treats a thrown request as a failure and keeps the item unread", async () => {
    vi.useFakeTimers();
    markRead.mockRejectedValueOnce(new Error("boom"));
    expect(await readOnOpen(["a"])).toBe(false);
    expect(unreadOf("a")).toBe(true);
  });
});
