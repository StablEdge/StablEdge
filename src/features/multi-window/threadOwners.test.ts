// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandError } from "../../platform/invoke";

const win = vi.hoisted(() => ({
  currentWindowLabel: vi.fn(() => "main"),
  openThreadWindow: vi.fn(async (_id: string | null) => "workspace-3"),
  focusThreadWindow: vi.fn(async (_id: string) => "workspace-2"),
  syncWindowThreads: vi.fn(async (_ids: string[]) => ({ rejected: [] as Owner[] })),
  listWindowThreadOwners: vi.fn(async () => [] as Owner[]),
}));
vi.mock("../../platform/windowIdentity", () => win);
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../stores/chatActions/chatGroupActions", () => ({
  chatGroupTabs: (s: FakeChat, id: string) =>
    s.focusedChatGroupId === id
      ? s.openTabIds
      : (s.chatGroups.find((g) => g.id === id)?.tabIds ?? []),
  chatGroupActiveId: (s: FakeChat, id: string) =>
    s.focusedChatGroupId === id
      ? s.activeThreadId
      : (s.chatGroups.find((g) => g.id === id)?.activeId ?? null),
}));
vi.mock("../../stores/chatStore", async () => {
  const { create } = await import("zustand");
  return { useChatStore: create<FakeChat>(() => ({}) as FakeChat) };
});

import { useChatStore } from "../../stores/chatStore";
import {
  focusThreadOwnerWindow,
  openThreadInNewWindow,
  threadOwnerWindow,
  useThreadOwnersStore,
  useThreadOwnerWindow,
} from "./threadOwners";
import { focusIfOpenElsewhere } from "./threadOwnersStore";
import { handleRejectedThreads, startWindowThreadsSync } from "./windowThreadsSync";
import { THREAD_OWNER_ERROR, WINDOW_THREADS_SYNC_DEBOUNCE_MS } from "./constants";

type Owner = { thread_id: string; window_label: string };
type Group = { id: string; tabIds: string[]; activeId: string | null };
type FakeChat = {
  _loaded: boolean;
  openTabIds: string[];
  activeThreadId: string | null;
  chatGroups: Group[];
  focusedChatGroupId: string;
  pinnedTabIds: string[];
  closeTab: (id: string) => void;
  closeChatGroup: (id: string) => void;
  deleteThread: (id: string) => Promise<void>;
};

const fake = () =>
  useChatStore as unknown as { getState: () => FakeChat; setState: (s: Partial<FakeChat>) => void };

function resetChat(patch: Partial<FakeChat> = {}): void {
  fake().setState({
    _loaded: true,
    openTabIds: ["a", "b"],
    activeThreadId: "a",
    chatGroups: [
      { id: "g1", tabIds: [], activeId: null },
      { id: "g2", tabIds: ["c"], activeId: "c" },
    ],
    focusedChatGroupId: "g1",
    pinnedTabIds: ["b"],
    closeTab: vi.fn((id: string) => {
      const s = fake().getState();
      const openTabIds = s.openTabIds.filter((t) => t !== id);
      fake().setState({
        openTabIds,
        activeThreadId: s.activeThreadId === id ? (openTabIds[0] ?? null) : s.activeThreadId,
      });
    }),
    closeChatGroup: vi.fn(),
    deleteThread: vi.fn(async () => {}),
    ...patch,
  });
}

function hostError(code: string) {
  return new CommandError({ code, message: code, retryable: false });
}

async function flush(): Promise<void> {
  // 只跑微任务，假定时器下也能用。
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  win.currentWindowLabel.mockReturnValue("main");
  win.openThreadWindow.mockResolvedValue("workspace-3");
  win.focusThreadWindow.mockResolvedValue("workspace-2");
  win.syncWindowThreads.mockResolvedValue({ rejected: [] });
  win.listWindowThreadOwners.mockResolvedValue([]);
  useThreadOwnersStore.setState({ owners: {} });
  resetChat();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("对话所在窗口缓存", () => {
  it("事件全量替换时滤掉本窗口自己的登记", () => {
    useThreadOwnersStore.getState().replace([
      { thread_id: "a", window_label: "main" },
      { thread_id: "x", window_label: "workspace-2" },
    ]);
    expect(threadOwnerWindow("a")).toBeNull();
    expect(threadOwnerWindow("x")).toBe("workspace-2");
    expect(threadOwnerWindow(null)).toBeNull();
    expect(threadOwnerWindow(undefined)).toBeNull();
  });

  it("refresh 用宿主返回的别的窗口登记整表替换", async () => {
    useThreadOwnersStore.setState({ owners: { old: "workspace-9" } });
    win.listWindowThreadOwners.mockResolvedValue([{ thread_id: "x", window_label: "workspace-2" }]);
    await useThreadOwnersStore.getState().refresh();
    expect(useThreadOwnersStore.getState().owners).toEqual({ x: "workspace-2" });
  });

  it("useThreadOwnerWindow 随登记变化重渲染", () => {
    const { result } = renderHook(() => useThreadOwnerWindow("x"));
    expect(result.current).toBeNull();
    act(() => useThreadOwnersStore.getState().replace([{ thread_id: "x", window_label: "w-2" }]));
    expect(result.current).toBe("w-2");
  });
});

describe("focusThreadOwnerWindow", () => {
  it("切过去成功返回 true", async () => {
    await expect(focusThreadOwnerWindow("x")).resolves.toBe(true);
    expect(win.focusThreadWindow).toHaveBeenCalledWith("x");
  });

  it("宿主说没有别的窗口开着：摘缓存、重拉并返回 false", async () => {
    useThreadOwnersStore.setState({ owners: { x: "workspace-2" } });
    win.focusThreadWindow.mockRejectedValue(hostError(THREAD_OWNER_ERROR.NOT_IN_OTHER_WINDOW));
    await expect(focusThreadOwnerWindow("x")).resolves.toBe(false);
    expect(threadOwnerWindow("x")).toBeNull();
    expect(win.listWindowThreadOwners).toHaveBeenCalled();
  });

  it("switchThread 的同步判断：缓存过期时就地打开一次", async () => {
    useThreadOwnersStore.setState({ owners: { x: "workspace-2" } });
    win.focusThreadWindow.mockRejectedValue(hostError(THREAD_OWNER_ERROR.NOT_IN_OTHER_WINDOW));
    const openHere = vi.fn(() => expect(focusIfOpenElsewhere("x", openHere)).toBe(false));
    expect(focusIfOpenElsewhere("x", openHere)).toBe(true);
    await flush();
    expect(openHere).toHaveBeenCalledTimes(1);
    expect(focusIfOpenElsewhere("y", openHere)).toBe(false);
  });
});

describe("openThreadInNewWindow", () => {
  it("缓存显示别的窗口开着：不新开，改切过去", async () => {
    useThreadOwnersStore.setState({ owners: { a: "workspace-2" } });
    await expect(openThreadInNewWindow("a")).resolves.toBe(true);
    expect(win.openThreadWindow).not.toHaveBeenCalled();
    expect(win.focusThreadWindow).toHaveBeenCalledWith("a");
  });

  it("宿主报已在别的窗口打开：改切过去", async () => {
    win.openThreadWindow.mockRejectedValue(hostError(THREAD_OWNER_ERROR.IN_OTHER_WINDOW));
    await expect(openThreadInNewWindow("a")).resolves.toBe(true);
    expect(win.focusThreadWindow).toHaveBeenCalledWith("a");
    expect(fake().getState().openTabIds).toEqual(["a", "b"]);
  });

  it("成功：本窗口摘掉标签与前置，不删对话", async () => {
    await expect(openThreadInNewWindow("b")).resolves.toBe(true);
    expect(win.openThreadWindow).toHaveBeenCalledWith("b");
    const s = fake().getState();
    expect(s.openTabIds).toEqual(["a"]);
    expect(s.pinnedTabIds).toEqual([]);
    expect(s.deleteThread).not.toHaveBeenCalled();
  });

  it("成功：非聚焦栏开着它时连栏一起摘掉", async () => {
    await openThreadInNewWindow("c");
    expect(
      fake()
        .getState()
        .chatGroups.map((g) => g.id),
    ).toEqual(["g1"]);
    expect(fake().getState().closeTab).not.toHaveBeenCalled();
  });

  it("null：开空窗口，不动本窗口标签；其它失败返回 false", async () => {
    await expect(openThreadInNewWindow(null)).resolves.toBe(true);
    expect(win.openThreadWindow).toHaveBeenCalledWith(null);
    expect(fake().getState().openTabIds).toEqual(["a", "b"]);
    win.openThreadWindow.mockRejectedValue(new Error("boom"));
    await expect(openThreadInNewWindow("a")).resolves.toBe(false);
    expect(win.focusThreadWindow).not.toHaveBeenCalled();
  });
});

describe("本窗口打开集合上报", () => {
  it("宿主退回的对话：记缓存、摘标签；当前对话被退回就切过去", () => {
    handleRejectedThreads([{ thread_id: "a", window_label: "workspace-2" }]);
    expect(threadOwnerWindow("a")).toBe("workspace-2");
    expect(fake().getState().openTabIds).toEqual(["b"]);
    expect(win.focusThreadWindow).toHaveBeenCalledWith("a");
    handleRejectedThreads([{ thread_id: "a", window_label: "workspace-2" }]);
    expect(fake().getState().openTabIds).toEqual(["b"]);
  });

  it("载入前不报；之后集合一变就去抖、只报一次", async () => {
    vi.useFakeTimers();
    resetChat({ _loaded: false });
    const stop = startWindowThreadsSync();
    await vi.advanceTimersByTimeAsync(WINDOW_THREADS_SYNC_DEBOUNCE_MS * 2);
    expect(win.syncWindowThreads).not.toHaveBeenCalled();

    fake().setState({ _loaded: true });
    fake().setState({ openTabIds: ["a", "b", "d"] });
    await vi.advanceTimersByTimeAsync(WINDOW_THREADS_SYNC_DEBOUNCE_MS);
    expect(win.syncWindowThreads).toHaveBeenCalledTimes(1);
    expect(win.syncWindowThreads).toHaveBeenCalledWith(["a", "b", "c", "d"]);

    fake().setState({ activeThreadId: "b" });
    await vi.advanceTimersByTimeAsync(WINDOW_THREADS_SYNC_DEBOUNCE_MS);
    expect(win.syncWindowThreads).toHaveBeenCalledTimes(1);
    stop();
  });

  it("上报返回 rejected 时按退回处理", async () => {
    vi.useFakeTimers();
    win.syncWindowThreads.mockResolvedValue({
      rejected: [{ thread_id: "b", window_label: "workspace-2" }],
    });
    const stop = startWindowThreadsSync();
    await vi.advanceTimersByTimeAsync(WINDOW_THREADS_SYNC_DEBOUNCE_MS);
    await flush();
    expect(fake().getState().openTabIds).toEqual(["a"]);
    expect(threadOwnerWindow("b")).toBe("workspace-2");
    stop();
  });
});
