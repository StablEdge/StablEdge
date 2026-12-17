import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
const syncForThread = vi.fn(async () => {});

vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ syncForThread }) },
}));

import type { ChatState } from "../chatState";
import {
  createSetThreadWorkspace,
  isThreadWorkspaceLocked,
  pendingThreadCreate,
  pendingThreadWorkspaceRebind,
  trackThreadCreate,
} from "./threadWorkspaceAction";

type Slice = Pick<
  ChatState,
  "threads" | "streamingByThread" | "segmentsByThread" | "activeThreadId" | "draftWorkspaceUuid"
>;

function makeStore(initial: Partial<Slice> = {}) {
  let state = {
    threads: [{ id: "t1", title: "", workspaceUuid: "ws-a", msgCount: 0 }],
    streamingByThread: {},
    segmentsByThread: {},
    activeThreadId: "t1",
    draftWorkspaceUuid: null,
    ...initial,
  } as unknown as ChatState;
  const get = () => state;
  const set = (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  const action = createSetThreadWorkspace(set as never, get as never);
  return { get, action };
}

const workspaceOf = (state: ChatState) => state.threads.find((t) => t.id === "t1")?.workspaceUuid;

beforeEach(() => {
  invokeCmd.mockReset();
  syncForThread.mockClear();
});

describe("isThreadWorkspaceLocked", () => {
  it("草稿与空对话可改，有消息/流式中/找不到对话即锁定", () => {
    const { get } = makeStore();
    expect(isThreadWorkspaceLocked(get(), null)).toBe(false);
    expect(isThreadWorkspaceLocked(get(), "t1")).toBe(false);
    expect(isThreadWorkspaceLocked(get(), "missing")).toBe(true);
    expect(
      isThreadWorkspaceLocked({ ...get(), streamingByThread: { t1: true } } as never, "t1"),
    ).toBe(true);
    expect(
      isThreadWorkspaceLocked(
        { ...get(), threads: [{ ...get().threads[0], msgCount: 2 }] } as never,
        "t1",
      ),
    ).toBe(true);
    expect(
      isThreadWorkspaceLocked(
        { ...get(), segmentsByThread: { t1: [{ role: "user" }] } } as never,
        "t1",
      ),
    ).toBe(true);
  });
});

describe("thread creation barrier", () => {
  it("首轮发送可等待 thread 与 workspace 绑定落库", async () => {
    let resolve!: () => void;
    const request = new Promise<void>((done) => (resolve = done));
    trackThreadCreate("new-local-thread", request);

    const pending = pendingThreadCreate("new-local-thread");
    expect(pending).toBeDefined();
    resolve();
    await pending;
    expect(pendingThreadCreate("new-local-thread")).toBeUndefined();
  });
});

describe("setThreadWorkspace", () => {
  it("草稿只记住选择并切换工作区，不调宿主", async () => {
    const { get, action } = makeStore({ activeThreadId: null });
    await expect(action(null, "ws-b")).resolves.toBe(true);
    expect(get().draftWorkspaceUuid).toBe("ws-b");
    expect(syncForThread).toHaveBeenCalledWith("ws-b");
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("空对话乐观改绑并落库，期间发送可等待改绑完成", async () => {
    let resolve!: () => void;
    invokeCmd.mockReturnValue(new Promise<void>((r) => (resolve = r)));
    const { get, action } = makeStore();
    const done = action("t1", "ws-b");
    expect(workspaceOf(get())).toBe("ws-b");
    expect(syncForThread).toHaveBeenCalledWith("ws-b");
    expect(invokeCmd).toHaveBeenCalledWith("thread_set_workspace", {
      id: "t1",
      workspaceUuid: "ws-b",
      scopeToken: "scope",
    });
    const pending = pendingThreadWorkspaceRebind("t1");
    expect(pending).toBeDefined();
    resolve();
    await expect(done).resolves.toBe(true);
    await pending;
    expect(pendingThreadWorkspaceRebind("t1")).toBeUndefined();
  });

  it("宿主拒绝时回滚到原项目", async () => {
    invokeCmd.mockRejectedValue(new Error("HasMessages"));
    const { get, action } = makeStore();
    await expect(action("t1", null)).resolves.toBe(false);
    expect(workspaceOf(get())).toBe("ws-a");
    expect(syncForThread).toHaveBeenLastCalledWith("ws-a");
  });

  it("已锁定的对话不发请求", async () => {
    const { get, action } = makeStore({
      threads: [{ id: "t1", title: "", workspaceUuid: "ws-a", msgCount: 1 }] as never,
    });
    await expect(action("t1", "ws-b")).resolves.toBe(false);
    expect(workspaceOf(get())).toBe("ws-a");
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
