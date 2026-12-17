import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
const ensureThreadPinned = vi.fn();
const inheritScope = vi.fn();

vi.mock("../../api/threadAccessScope", () => ({
  inheritThreadAccessScope: (...args: unknown[]) => inheritScope(...args),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope",
  captureAccountScopeToken: () => null,
}));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../../i18n/t", () => ({
  tChat: (key: string, values?: { title?: string }) =>
    key === "fork.title" ? `分叉：${values?.title ?? ""}` : key,
}));
vi.mock("../modelStore", () => ({
  useModelStore: {
    getState: () => ({
      modelByThread: { parent: "model-a" },
      thinkingByThread: { parent: true },
      selectedModelKey: "model-default",
      enableThinking: false,
      ensureThreadPinned,
    }),
  },
  resolveThreadModelKey: (s: { modelByThread: Record<string, string> }, id: string) =>
    s.modelByThread[id],
  resolveThreadThinking: (s: { thinkingByThread: Record<string, boolean> }, id: string) =>
    s.thinkingByThread[id],
}));

vi.mock("../../platform/sidecar", () => ({ sidecarFetch: vi.fn() }));

import type { ChatState } from "../chatState";

type Segment = ChatState["segmentsByThread"][string][number];
import {
  createForkThread,
  forkTitle,
  lastAssistantTurnId,
  threadForkBlocker,
} from "./threadForkAction";

const seg = (seqNo: number, turnId: string, role: "user" | "assistant") =>
  ({ id: `seg-parent-${seqNo}`, threadId: "parent", turnId, seqNo, role }) as unknown as Segment;

function makeStore(initial: Partial<ChatState> = {}) {
  let state = {
    threads: [{ id: "parent", title: "原对话", createdAt: 1, updatedAt: 1 }],
    streamingByThread: {},
    segmentsByThread: { parent: [seg(0, "u1", "user"), seg(1, "a1", "assistant")] },
    modeByThread: { parent: "focus" },
    errorNoticeByThread: {},
    switchThread: vi.fn(),
    ...initial,
  } as unknown as ChatState;
  const get = () => state;
  const set = (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  return { get, fork: createForkThread(set as never, get as never) };
}

const forkRow = (id: string) => ({
  id,
  title: "分叉：原对话",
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
  forked_from: { thread_id: "parent", anchor_turn_id: "a1", forked_at: 2 },
  archived_at: null,
});

beforeEach(() => {
  invokeCmd.mockReset();
  ensureThreadPinned.mockClear();
  inheritScope.mockReset();
  inheritScope.mockResolvedValue({ scope: "restricted", source: "global", revision: 0 });
});

describe("forkTitle", () => {
  it("沿用原标题、不加前缀（Q346），旧的带前缀标题原样保留", () => {
    expect(forkTitle("原对话")).toBe("原对话");
    expect(forkTitle("分叉：原对话")).toBe("分叉：原对话");
  });
});

describe("lastAssistantTurnId", () => {
  it("取序号最大的 assistant 回合，没有回答时为空", () => {
    expect(
      lastAssistantTurnId([
        seg(3, "a2", "assistant"),
        seg(1, "a1", "assistant"),
        seg(4, "u3", "user"),
      ]),
    ).toBe("a2");
    expect(lastAssistantTurnId([seg(0, "u1", "user")])).toBeNull();
  });

  it("对话生成中时跳过在途回合，取它之前已结束的回合", () => {
    expect(lastAssistantTurnId([seg(1, "a1", "assistant"), seg(3, "a2", "assistant")], "a2")).toBe(
      "a1",
    );
  });
});

describe("threadForkBlocker", () => {
  const streaming = { streamingByThread: { parent: { turnId: "a2" } } };

  it("生成中的对话可以从已结束的回合分叉，只有在途回合本身不行", () => {
    const { get } = makeStore(streaming as never);
    expect(threadForkBlocker(get(), "parent", "a1")).toBeNull();
    expect(threadForkBlocker(get(), "parent", "a2")).toBe("streaming");
  });

  it("任务构建、渠道对话与不存在的对话不能分叉", () => {
    const { get } = makeStore();
    expect(threadForkBlocker(get(), "missing", "a1")).toBe("missing");
    expect(
      threadForkBlocker({ ...get(), modeByThread: { parent: "task" } } as never, "parent", "a1"),
    ).toBe("task");
    const channel = { ...get(), threads: [{ id: "channel-lark-x", title: "" }] } as never;
    expect(threadForkBlocker(channel, "channel-lark-x", "a1")).toBe("channel");
  });
});

describe("createForkThread", () => {
  it("新对话沿用父对话的模式与模型，并切过去", async () => {
    invokeCmd.mockImplementation(async (_cmd: string, args: { request: { newThreadId: string } }) =>
      forkRow(args.request.newThreadId),
    );
    const { get, fork } = makeStore();

    const id = await fork("parent", "a1");

    expect(id).toMatch(/^thread-[0-9a-f]{32}$/);
    const [, args] = invokeCmd.mock.calls[0];
    expect(args.request).toMatchObject({ parentThreadId: "parent", anchorTurnId: "a1" });
    expect(args.request.newThreadId).toBe(id);
    expect(ensureThreadPinned).toHaveBeenCalledWith(id, {
      modelKey: "model-a",
      enableThinking: true,
    });
    expect(get().modeByThread[id!]).toBe("focus");
    const child = get().threads.find((thread) => thread.id === id);
    expect(child?.forkedFrom).toEqual({ threadId: "parent", anchorTurnId: "a1", forkedAt: 2 });
    expect(get().switchThread).toHaveBeenCalledWith(id);
  });

  it("分叉成功后调宿主 thread_safety_inherit（只复制桌面显式档，契约 §7.13）", async () => {
    invokeCmd.mockImplementation(
      async (cmd: string, args: { request?: { newThreadId: string } }) =>
        cmd === "thread_safety_inherit" ? { level: "confirm" } : forkRow(args.request!.newThreadId),
    );
    const { fork } = makeStore();

    const id = await fork("parent", "a1");

    expect(invokeCmd).toHaveBeenCalledWith("thread_safety_inherit", {
      sourceId: "parent",
      targetId: id,
      scopeToken: expect.anything(),
    });
  });

  it("安全确认档继承失败不影响分叉本身", async () => {
    invokeCmd.mockImplementation(
      async (cmd: string, args: { request?: { newThreadId: string } }) => {
        if (cmd === "thread_safety_inherit") throw { code: "THREAD_SAFETY_STORAGE_FAILED" };
        return forkRow(args.request!.newThreadId);
      },
    );
    const { get, fork } = makeStore();

    const id = await fork("parent", "a1");

    expect(id).toBeTruthy();
    expect(get().switchThread).toHaveBeenCalledWith(id);
  });

  it("分叉失败时不调 thread_safety_inherit", async () => {
    invokeCmd.mockRejectedValue({ code: "VALIDATION_FAILED", message: "x" });
    const { fork } = makeStore();

    expect(await fork("parent", "a1")).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalledWith("thread_safety_inherit", expect.anything());
  });

  const hostWithWorktreeList = async (cmd: string, args: { request?: { newThreadId: string } }) =>
    cmd === "thread_worktree_list" ? { sessions: [] } : forkRow(args.request!.newThreadId);

  it("在工作树中分叉：请求带 worktree，并在切过去之前拉好工作树列表", async () => {
    invokeCmd.mockImplementation(hostWithWorktreeList);
    const { get, fork } = makeStore();

    const id = await fork("parent", "a1", { worktree: true });

    expect(invokeCmd.mock.calls.map(([cmd]) => cmd)).toEqual([
      "thread_fork",
      "thread_worktree_list",
      "thread_safety_inherit",
    ]);
    expect(invokeCmd.mock.calls[0][1].request.worktree).toBe(true);
    expect(get().switchThread).toHaveBeenCalledWith(id);
  });

  it("普通分叉不开工作树，但同样先同步工作树列表（面板不沿用父对话的工作树目录）", async () => {
    invokeCmd.mockImplementation(hostWithWorktreeList);
    const { fork } = makeStore();
    await fork("parent", "a1");
    expect(invokeCmd.mock.calls.map(([cmd]) => cmd)).toEqual([
      "thread_fork",
      "thread_worktree_list",
      "thread_safety_inherit",
    ]);
    expect(invokeCmd.mock.calls[0][1].request.worktree).toBe(false);
  });

  it("宿主拒绝时在父对话上提示原因，不新增对话", async () => {
    invokeCmd.mockRejectedValue({ code: "VALIDATION_FAILED", message: "父对话不存在" });
    const { get, fork } = makeStore();

    expect(await fork("parent", "a1")).toBeNull();
    expect(get().threads).toHaveLength(1);
    expect(get().errorNoticeByThread.parent?.detail.message).toBe("父对话不存在");
  });

  it("从在途回合分叉直接拒绝，不调用宿主", async () => {
    const { get, fork } = makeStore({
      streamingByThread: { parent: { turnId: "a1" } },
    } as never);

    expect(await fork("parent", "a1")).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(get().errorNoticeByThread.parent).toBeDefined();
  });

  it("对话生成中仍可从之前的回合分叉", async () => {
    invokeCmd.mockImplementation(async (_cmd: string, args: { request: { newThreadId: string } }) =>
      forkRow(args.request.newThreadId),
    );
    const { fork } = makeStore({ streamingByThread: { parent: { turnId: "a2" } } } as never);

    expect(await fork("parent", "a1")).toMatch(/^thread-[0-9a-f]{32}$/);
    expect(invokeCmd.mock.calls[0][0]).toBe("thread_fork");
  });
});
