/**
 * chatPersistence：按 thread 隔离的防抖 / 节流落盘契约。
 *
 * 锁定三块行为（Bug：流式从不落盘 + 全局单 timer 互相取消）：
 * - `scheduleSave`：同 thread 防抖合并；**不同 thread 并行互不取消**；
 * - `scheduleStreamingSave`：窗口外立即落盘、窗口内合并为一次尾随落盘
 *   （保存最新一次传入的 segments）、多 thread 并行互不串扰；
 * - `saveThreadNow`：立即落盘并合并掉同 thread 未触发的防抖。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import type { ChatSegment } from "../entities/chat/types";

const invokeCmdMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import { CMD } from "../platform/commands";
import {
  scheduleSave,
  saveThreadNow,
  flushThreadSave,
  scheduleStreamingSave,
  resetChatPersistenceForTest,
  STREAM_SAVE_INTERVAL_MS,
} from "./chatPersistence";
import {
  getThreadHydratedRevision,
  markThreadHydrated,
  resetThreadHydration,
} from "./chatHydrationGate";
import { clearAccountScopeToken, installAccountScopeToken } from "../platform/accountScope";

function seg(threadId: string, content: string): ChatSegment {
  return {
    id: `seg-${threadId}-${content}`,
    threadId,
    turnId: `turn-${threadId}`,
    seqNo: 0,
    createdAt: 1,
    role: "assistant",
    segType: "assistant_final",
    content,
  };
}

/** 收集已发起的保存调用 [threadId, content[]]，便于断言次序与内容。 */
function savedCalls(): Array<{ threadId: string; contents: string[] }> {
  return invokeCmdMock.mock.calls
    .filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_SAVE)
    .map(([, args]) => {
      const { threadId, data } = args as { threadId: string; data: string };
      const parsed = JSON.parse(data) as ChatSegment[];
      return { threadId, contents: parsed.map((s) => s.content) };
    });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-12T00:00:00Z"));
  resetChatPersistenceForTest();
  resetThreadHydration();
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p2_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p2_test",
    generation: 1,
  });
  markThreadHydrated("t1");
  markThreadHydrated("t2");
  invokeCmdMock.mockClear();
  // 节流"上次保存时刻"初始为 0：推进系统时间远超一个窗口，保证首调用走立即分支。
  vi.advanceTimersByTime(STREAM_SAVE_INTERVAL_MS * 2);
});

afterEach(() => {
  resetChatPersistenceForTest();
  resetThreadHydration();
  clearAccountScopeToken();
  vi.useRealTimers();
});

describe("完整水合门禁", () => {
  it("局部分页状态不得覆盖完整历史", () => {
    resetThreadHydration();
    saveThreadNow("partial", [seg("partial", "tail-only")]);
    expect(savedCalls()).toEqual([]);
  });
});

describe("scheduleSave（按 thread 防抖）", () => {
  it("同 thread 连续调用合并为最后一次", () => {
    scheduleSave("t1", [seg("t1", "v1")]);
    scheduleSave("t1", [seg("t1", "v2")]);
    vi.runOnlyPendingTimers();
    expect(savedCalls()).toEqual([{ threadId: "t1", contents: ["v2"] }]);
  });

  it("不同 thread 并行调度互不取消（修复全局单 timer 互踩）", () => {
    scheduleSave("t1", [seg("t1", "a")]);
    scheduleSave("t2", [seg("t2", "b")]);
    vi.runOnlyPendingTimers();
    const calls = savedCalls();
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.threadId).sort()).toEqual(["t1", "t2"]);
  });

  it("generation 变化后丢弃旧账号的 pending save", () => {
    scheduleSave("t1", [seg("t1", "account-a")]);
    installAccountScopeToken({
      authTenantId: "tenant-b",
      principalKey: "p2_b",
      storageTenantKey: "tenant-b",
      storageUserKey: "p2_b",
      generation: 2,
    });
    vi.runOnlyPendingTimers();
    expect(savedCalls()).toEqual([]);
  });
});

describe("saveThreadNow（立即落盘）", () => {
  it("立即保存且合并掉同 thread 未触发的防抖", () => {
    scheduleSave("t1", [seg("t1", "stale")]);
    saveThreadNow("t1", [seg("t1", "fresh")]);
    expect(savedCalls()).toEqual([{ threadId: "t1", contents: ["fresh"] }]);
    vi.runOnlyPendingTimers();
    // 防抖 timer 已被合并：不会再补一次 stale 保存。
    expect(savedCalls()).toHaveLength(1);
  });
});

describe("flushThreadSave（落盘并等写完）", () => {
  it("撤掉尾随的流式保存，写最新一份并等它返回", async () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    scheduleStreamingSave("t1", [seg("t1", "v2")]);
    let done = false;
    const flushed = flushThreadSave("t1", [seg("t1", "v3")]).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    await flushed;
    expect(done).toBe(true);
    expect(savedCalls().map((c) => c.contents)).toEqual([["v1"], ["v3"]]);
    vi.runOnlyPendingTimers();
    expect(savedCalls()).toHaveLength(2);
  });
});

describe("scheduleStreamingSave（流式节流）", () => {
  it("窗口外首次调用立即落盘", () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    expect(savedCalls()).toEqual([{ threadId: "t1", contents: ["v1"] }]);
  });

  it("窗口内连续调用合并为一次尾随落盘，保存最新 segments", async () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    scheduleStreamingSave("t1", [seg("t1", "v2")]);
    scheduleStreamingSave("t1", [seg("t1", "v3")]);
    expect(savedCalls()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);
    const calls = savedCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ threadId: "t1", contents: ["v3"] });
  });

  it("多 thread 并行节流互不串扰", () => {
    scheduleStreamingSave("t1", [seg("t1", "a")]);
    scheduleStreamingSave("t2", [seg("t2", "b")]);
    // 两个 thread 的首调用都应立即落盘（节流状态按 thread 隔离）。
    const calls = savedCalls();
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.threadId).sort()).toEqual(["t1", "t2"]);
  });

  it("跨窗口的调用各自立即落盘", async () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS + 1);
    scheduleStreamingSave("t1", [seg("t1", "v2")]);
    expect(savedCalls()).toHaveLength(2);
  });
});

describe("同 thread 写盘串行化（revision 由宿主返回）", () => {
  it("前端不哈希 payload：expectedRevision 取宿主上次返回值，且在途期间只补最新一份", async () => {
    let resolveFirst: (revision: number) => void = () => undefined;
    invokeCmdMock.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    saveThreadNow("t1", [seg("t1", "v1")]);
    // 上一笔未返回：连续两次请求都不发 IPC，只保留最新一份。
    saveThreadNow("t1", [seg("t1", "v2")]);
    saveThreadNow("t1", [seg("t1", "v3")]);
    expect(savedCalls()).toHaveLength(1);
    expect(invokeCmdMock.mock.calls[0]?.[1]).toMatchObject({ expectedRevision: null });

    invokeCmdMock.mockResolvedValueOnce(99);
    resolveFirst(42);
    await vi.advanceTimersByTimeAsync(0);

    const calls = savedCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ threadId: "t1", contents: ["v3"] });
    expect(invokeCmdMock.mock.calls[1]?.[1]).toMatchObject({ expectedRevision: 42 });
    expect(getThreadHydratedRevision("t1")).toBe(99);
  });

  it("不同 thread 的在途写盘互不阻塞", () => {
    invokeCmdMock.mockImplementationOnce(() => new Promise<number>(() => undefined));
    saveThreadNow("t1", [seg("t1", "a")]);
    saveThreadNow("t2", [seg("t2", "b")]);
    expect(savedCalls().map((c) => c.threadId)).toEqual(["t1", "t2"]);
  });
});

describe("增量写盘（THREAD_MESSAGES_PATCH）", () => {
  function numbered(content: string, seqNo: number, id = `s${seqNo}`): ChatSegment {
    return { ...seg("t1", content), id, seqNo };
  }
  const history = () => Array.from({ length: 10 }, (_, i) => numbered(`m${i + 1}`, i + 1));
  const patchCalls = () =>
    invokeCmdMock.mock.calls
      .filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_PATCH)
      .map(([, args]) => args as Record<string, unknown>);

  async function savedOnceAt(revision: number): Promise<void> {
    invokeCmdMock.mockResolvedValueOnce(revision);
    saveThreadNow("t1", history());
    await vi.advanceTimersByTimeAsync(0);
  }

  it("首次完整保存，之后只发变化段与删除的段 id", async () => {
    await savedOnceAt(10);
    expect(savedCalls()).toHaveLength(1);

    invokeCmdMock.mockResolvedValueOnce(11);
    const next = history().slice(1);
    next[1] = numbered("m3-edited", 3);
    next.push(numbered("m11", 11));
    next.push(numbered("m12", 12));
    saveThreadNow("t1", next);
    await vi.advanceTimersByTimeAsync(0);

    expect(savedCalls()).toHaveLength(1);
    const [patch] = patchCalls();
    expect(patch).toMatchObject({ threadId: "t1", removedIds: ["s1"], expectedRevision: 10 });
    const upserts = JSON.parse(patch.upsertsJson as string) as ChatSegment[];
    expect(upserts.map((s) => s.content)).toEqual(["m3-edited", "m11", "m12"]);
    expect(getThreadHydratedRevision("t1")).toBe(11);
  });

  it("内容没变时不发 IPC", async () => {
    await savedOnceAt(10);
    saveThreadNow("t1", history());
    await vi.advanceTimersByTimeAsync(0);
    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
  });

  it("增量被拒时退回完整保存", async () => {
    await savedOnceAt(10);
    invokeCmdMock.mockRejectedValueOnce(new Error("THREAD_MESSAGES_PATCH_UNSUPPORTED"));
    invokeCmdMock.mockResolvedValueOnce(12);
    const next = history();
    next[3] = numbered("m4-edited", 4);
    saveThreadNow("t1", next);
    await vi.advanceTimersByTimeAsync(0);

    expect(patchCalls()).toHaveLength(1);
    expect(savedCalls()[1]?.contents[3]).toBe("m4-edited");
    expect(savedCalls()[1]?.contents).toHaveLength(10);
    expect(getThreadHydratedRevision("t1")).toBe(12);
  });

  it("revision 被别处改过后基线失效，改发完整保存", async () => {
    await savedOnceAt(10);
    markThreadHydrated("t1", 20);
    const next = history();
    next[3] = numbered("m4-edited", 4);
    saveThreadNow("t1", next);
    await vi.advanceTimersByTimeAsync(0);
    expect(patchCalls()).toHaveLength(0);
    expect(savedCalls()).toHaveLength(2);
  });

  it("段 id 重复时只能完整保存", async () => {
    invokeCmdMock.mockResolvedValueOnce(10);
    saveThreadNow("t1", [numbered("a", 1, "dup"), numbered("b", 2, "dup")]);
    await vi.advanceTimersByTimeAsync(0);
    saveThreadNow("t1", [numbered("a", 1, "dup"), numbered("c", 2, "dup")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(patchCalls()).toHaveLength(0);
    expect(savedCalls()).toHaveLength(2);
  });
});
