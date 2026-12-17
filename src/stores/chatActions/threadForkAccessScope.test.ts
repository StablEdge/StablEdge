/**
 * 分叉时新对话的文件访问范围（docs/events.md §2.61）：打开新对话之前先让宿主继承；宿主抄不成会把
 * 新对话固定成受限，命令失败（连受限也没写进去）就撤销新对话、拦住这次分叉，不能落到全局。
 */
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
vi.mock("../../platform/sidecar", () => ({ sidecarFetch: vi.fn() }));
vi.mock("../../i18n/t", () => ({ tChat: (key: string) => key }));
vi.mock("../modelStore", () => ({
  useModelStore: { getState: () => ({ ensureThreadPinned }) },
  resolveThreadModelKey: () => "model-a",
  resolveThreadThinking: () => false,
}));

import type { ChatState } from "../chatState";
import { createForkThread } from "./threadForkAction";

function makeStore() {
  let state = {
    threads: [{ id: "parent", title: "原对话", createdAt: 1, updatedAt: 1 }],
    streamingByThread: {},
    segmentsByThread: {
      parent: [
        { id: "seg-parent-1", threadId: "parent", turnId: "a1", seqNo: 1, role: "assistant" },
      ],
    },
    modeByThread: { parent: "focus" },
    errorNoticeByThread: {},
    switchThread: vi.fn(),
  } as unknown as ChatState;
  const get = () => state;
  const set = (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  };
  return { get, fork: createForkThread(set as never, get as never) };
}

const forkRow = (id: string) => ({
  id,
  title: "原对话",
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

type HostArgs = { request?: { newThreadId: string } };
/** 宿主：分叉成功、工作树列表为空；`deleteFails` 时撤销新对话报错。 */
const host =
  (deleteFails = false) =>
  async (cmd: string, args: HostArgs) => {
    if (cmd === "thread_fork") return forkRow(args.request!.newThreadId);
    if (cmd === "thread_worktree_list") return { sessions: [] };
    if (cmd === "thread_delete" && deleteFails) throw { code: "STORAGE_FAILED" };
    return undefined;
  };
const commands = () => invokeCmd.mock.calls.map(([cmd]) => cmd);

beforeEach(() => {
  invokeCmd.mockReset();
  ensureThreadPinned.mockClear();
  inheritScope.mockReset();
});

describe("分叉时继承文件访问范围", () => {
  it("打开新对话之前先让宿主继承，继承上了才打开", async () => {
    inheritScope.mockResolvedValue({ scope: "restricted", source: "thread", revision: 1 });
    invokeCmd.mockImplementation(host());
    const { get, fork } = makeStore();

    const id = await fork("parent", "a1");

    expect(id).toBeTruthy();
    expect(inheritScope).toHaveBeenCalledWith("parent", id);
    const switched = vi.mocked(get().switchThread).mock.invocationCallOrder[0];
    expect(inheritScope.mock.invocationCallOrder[0]).toBeLessThan(switched);
    expect(commands()).not.toContain("thread_delete");
  });

  it("没继承上（连受限也没写进去）：撤销新对话、拦住分叉、提示重试", async () => {
    inheritScope.mockRejectedValue({ code: "THREAD_ACCESS_SCOPE_STORAGE_FAILED" });
    invokeCmd.mockImplementation(host());
    const { get, fork } = makeStore();

    expect(await fork("parent", "a1")).toBeNull();

    const newId = invokeCmd.mock.calls[0][1].request.newThreadId;
    expect(commands()).toEqual(["thread_fork", "thread_delete"]);
    expect(invokeCmd).toHaveBeenCalledWith("thread_delete", { id: newId, scopeToken: "scope" });
    // 撤销是自动删除：不带 cascadeSubagents，不连带删子代理对话（Q-286-6）
    expect(invokeCmd.mock.calls[1][1]).not.toHaveProperty("cascadeSubagents");
    // 新对话没有进列表、没有被打开，也没有去继承别的设置
    expect(get().threads).toHaveLength(1);
    expect(get().switchThread).not.toHaveBeenCalled();
    expect(ensureThreadPinned).not.toHaveBeenCalled();
    expect(get().errorNoticeByThread.parent?.detail.message).toBe("fork.scopeInheritFailed");
  });

  it("撤销新对话也失败时照样拦住，不打开新对话", async () => {
    inheritScope.mockRejectedValue({ code: "THREAD_ACCESS_SCOPE_STORAGE_FAILED" });
    invokeCmd.mockImplementation(host(true));
    const { get, fork } = makeStore();

    expect(await fork("parent", "a1")).toBeNull();
    expect(commands()).toEqual(["thread_fork", "thread_delete"]);
    expect(get().threads).toHaveLength(1);
    expect(get().switchThread).not.toHaveBeenCalled();
    expect(get().errorNoticeByThread.parent?.detail.message).toBe("fork.scopeInheritFailed");
  });
});
