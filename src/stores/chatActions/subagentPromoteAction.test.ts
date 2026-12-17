import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
const ensureThreadPinned = vi.fn();
const flushThreadSave = vi.fn(async () => {});
const hydrated = new Set<string>();
const inheritScope = vi.fn();

vi.mock("../../api/threadAccessScope", () => ({
  inheritThreadAccessScope: (...args: unknown[]) => inheritScope(...args),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../platform/sidecar", () => ({ sidecarFetch: vi.fn() }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../../i18n/t", () => ({
  tChat: (key: string, values?: { title?: string }) =>
    key === "worker.promoteThreadTitle" ? `子任务：${values?.title ?? ""}` : key,
}));
vi.mock("../chatPersistence", () => ({
  flushThreadSave: (...args: unknown[]) => flushThreadSave(...(args as [])),
}));
vi.mock("../chatHydrationGate", () => ({ isThreadHydrated: (id: string) => hydrated.has(id) }));
vi.mock("../modelStore", () => ({
  useModelStore: { getState: () => ({ ensureThreadPinned }) },
  resolveThreadModelKey: () => "model-a",
  resolveThreadThinking: () => false,
}));

import type { ChatState } from "../chatState";
import type { WorkerInfo } from "../../entities/chat/workerTypes";
import { canPromoteSubagent, createPromoteSubagent } from "./subagentPromoteAction";

const worker = (patch: Partial<WorkerInfo> = {}): WorkerInfo => ({
  id: "w1",
  title: "查资料",
  status: "done",
  parentThreadId: "parent",
  ...patch,
});

function makeStore(initial: Partial<ChatState> = {}) {
  let state = {
    threads: [{ id: "parent", title: "原对话", createdAt: 1, updatedAt: 1 }],
    streamingByThread: {},
    segmentsByThread: { parent: [], "subagent-w1": [] },
    modeByThread: { parent: "focus" },
    errorNoticeByThread: {},
    switchThread: vi.fn(),
    ...initial,
  } as unknown as ChatState;
  const get = () => state;
  const set = (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  return { get, promote: createPromoteSubagent(set as never, get as never) };
}

const promotedRow = (id: string, anchor: string) => ({
  id,
  title: "子任务：查资料",
  created_at: 2,
  updated_at: 2,
  is_pinned: false,
  msg_count: 2,
  token_count: 0,
  summary: null,
  workspace_uuid: null,
  cache_epoch: 1,
  history_trim_fingerprint: "",
  structure_fingerprint: "",
  scope_fingerprint: "",
  model_config_fingerprint: "",
  cache_boundary_pending: null,
  usage_segment_id: null,
  mode_signature: "agent:focus",
  archived_at: null,
  forked_from: {
    thread_id: "parent",
    anchor_turn_id: anchor,
    forked_at: 2,
    subagent_thread_id: "subagent-w1",
  },
});

beforeEach(() => {
  invokeCmd.mockReset();
  ensureThreadPinned.mockClear();
  flushThreadSave.mockClear();
  hydrated.clear();
  inheritScope.mockReset();
  inheritScope.mockResolvedValue({ scope: "restricted", source: "global", revision: 0 });
});

describe("canPromoteSubagent", () => {
  it("只有跑完的顶层子执行线可以转成对话", () => {
    expect(canPromoteSubagent(worker())).toBe(true);
    expect(canPromoteSubagent(worker({ status: "error" }))).toBe(true);
    expect(canPromoteSubagent(worker({ status: "cancelled" }))).toBe(true);
    expect(canPromoteSubagent(worker({ status: "running" }))).toBe(false);
    expect(canPromoteSubagent(worker({ status: "pending" }))).toBe(false);
    expect(canPromoteSubagent(worker({ parentThreadId: undefined }))).toBe(false);
    expect(canPromoteSubagent(worker({ parentThreadId: "subagent-outer" }))).toBe(false);
    expect(canPromoteSubagent(worker({ instanceThreadId: "team-member-x" }))).toBe(false);
  });
});

describe("createPromoteSubagent", () => {
  it("不带记忆时只复制子执行线，不带分叉点", async () => {
    invokeCmd.mockImplementation(async (_cmd: string, args: { request: { newThreadId: string } }) =>
      promotedRow(args.request.newThreadId, ""),
    );
    hydrated.add("subagent-w1");
    hydrated.add("parent");
    const { get, promote } = makeStore();

    const id = await promote(worker(), "a1");

    expect(id).toMatch(/^thread-[0-9a-f]{32}$/);
    const [cmd, args] = invokeCmd.mock.calls[0];
    expect(cmd).toBe("thread_promote_subagent");
    expect(args.request.newThreadId).toBe(id);
    expect(args.request).toMatchObject({
      subagentThreadId: "subagent-w1",
      parentThreadId: "parent",
      workerId: "w1",
      anchorTurnId: null,
      title: "子任务：查资料",
    });
    expect(flushThreadSave).toHaveBeenCalledTimes(1);
    expect(get().modeByThread[id!]).toBe("focus");
    expect(get().switchThread).toHaveBeenCalledWith(id);
    // 新对话的文件访问范围跟主对话（docs/events.md §2.61）
    expect(inheritScope).toHaveBeenCalledWith("parent", id);
  });

  it("访问范围没继承上：撤销新对话、不打开，提示在主对话上", async () => {
    inheritScope.mockRejectedValue({ code: "THREAD_ACCESS_SCOPE_STORAGE_FAILED" });
    invokeCmd.mockImplementation(
      async (cmd: string, args: { request?: { newThreadId: string } }) =>
        cmd === "thread_promote_subagent" ? promotedRow(args.request!.newThreadId, "") : undefined,
    );
    const { get, promote } = makeStore();

    expect(await promote(worker(), "a1")).toBeNull();

    const newId = invokeCmd.mock.calls[0][1].request.newThreadId;
    expect(invokeCmd.mock.calls.map(([cmd]) => cmd)).toEqual([
      "thread_promote_subagent",
      "thread_delete",
    ]);
    // 删的是刚建的新对话，不是子执行线也不是主对话
    expect(invokeCmd).toHaveBeenCalledWith("thread_delete", { id: newId, scopeToken: "scope" });
    expect(get().threads).toHaveLength(1);
    expect(get().switchThread).not.toHaveBeenCalled();
    expect(get().errorNoticeByThread.parent?.detail.message).toBe("fork.scopeInheritFailed");
  });

  it("带记忆时截到派发那一轮，并先把主对话落盘", async () => {
    invokeCmd.mockImplementation(async (_cmd: string, args: { request: { newThreadId: string } }) =>
      promotedRow(args.request.newThreadId, "a1"),
    );
    hydrated.add("subagent-w1");
    hydrated.add("parent");
    const { promote } = makeStore();

    await promote(worker({ contextFork: true }), "a1");

    expect(invokeCmd.mock.calls[0][1].request.anchorTurnId).toBe("a1");
    expect(flushThreadSave.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      "subagent-w1",
      "parent",
    ]);
  });

  it("实例线程用实例 id；没载入内存的线程不刷盘", async () => {
    invokeCmd.mockImplementation(async (_cmd: string, args: { request: { newThreadId: string } }) =>
      promotedRow(args.request.newThreadId, ""),
    );
    const { promote } = makeStore();

    await promote(worker({ instanceThreadId: "subagent-instance-abc" }), "a1");

    expect(invokeCmd.mock.calls[0][1].request.subagentThreadId).toBe("subagent-instance-abc");
    expect(flushThreadSave).not.toHaveBeenCalled();
  });

  it("派发那一轮还在生成时带记忆的转换被拒绝", async () => {
    const { get, promote } = makeStore({
      streamingByThread: { parent: { turnId: "a1" } },
    } as never);

    expect(await promote(worker({ contextFork: true }), "a1")).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(get().errorNoticeByThread.parent?.detail.message).toBe("worker.promoteBlockedStreaming");
  });

  it("运行中的子执行线不能转换；宿主失败时提示在主对话上", async () => {
    const { get, promote } = makeStore();
    expect(await promote(worker({ status: "running" }), "a1")).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalled();

    invokeCmd.mockRejectedValue({ code: "VALIDATION_FAILED", message: "子代理执行线不存在" });
    expect(await promote(worker(), "a1")).toBeNull();
    expect(get().threads).toHaveLength(1);
    expect(get().errorNoticeByThread.parent?.detail.message).toBe("子代理执行线不存在");
  });
});
