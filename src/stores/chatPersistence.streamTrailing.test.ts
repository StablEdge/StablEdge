/**
 * chatPersistence：收尾快照不被晚到的流式尾随保存盖回。
 *
 * 流式节流的尾随保存握着登记时的快照，最迟一个节流窗口后才落盘。收尾时 `scheduleSave` /
 * `saveThreadNow` 传入的是更新的完整快照（带 endedAt、中断标记等），必须同时撤掉同 thread 的
 * 尾随保存，否则旧快照晚到，把收尾内容写回旧样。`flushThreadSave` 原有行为见 chatPersistence.test.ts。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatSegment } from "../entities/chat/types";

const invokeCmdMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import { CMD } from "../platform/commands";
import {
  resetChatPersistenceForTest,
  saveThreadNow,
  scheduleSave,
  scheduleStreamingSave,
  STREAM_SAVE_INTERVAL_MS,
} from "./chatPersistence";
import { markThreadHydrated, resetThreadHydration } from "./chatHydrationGate";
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

/** 已发起的完整保存 [threadId, content[]]，按发起顺序。 */
function savedCalls(): Array<{ threadId: string; contents: string[] }> {
  return invokeCmdMock.mock.calls
    .filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_SAVE)
    .map(([, args]) => {
      const { threadId, data } = args as { threadId: string; data: string };
      const parsed = JSON.parse(data) as ChatSegment[];
      return { threadId, contents: parsed.map((s) => s.content) };
    });
}

const contentsOf = (threadId: string) =>
  savedCalls()
    .filter((c) => c.threadId === threadId)
    .map((c) => c.contents);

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

describe("收尾保存撤掉同 thread 的流式尾随保存", () => {
  it("scheduleSave：推进过尾随窗口后，最后落盘的是收尾快照", async () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    scheduleStreamingSave("t1", [seg("t1", "v2")]);
    scheduleSave("t1", [seg("t1", "settled")]);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);

    expect(contentsOf("t1")).toEqual([["v1"], ["settled"]]);
  });

  it("saveThreadNow：立即写收尾快照，尾随保存不再晚到", async () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    scheduleStreamingSave("t1", [seg("t1", "v2")]);
    await vi.advanceTimersByTimeAsync(0);
    saveThreadNow("t1", [seg("t1", "settled")]);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);

    expect(contentsOf("t1")).toEqual([["v1"], ["settled"]]);
  });

  it("只撤本 thread 的尾随保存，其他 thread 的照常落盘", async () => {
    scheduleStreamingSave("t1", [seg("t1", "a1")]);
    scheduleStreamingSave("t1", [seg("t1", "a2")]);
    scheduleStreamingSave("t2", [seg("t2", "b1")]);
    scheduleStreamingSave("t2", [seg("t2", "b2")]);
    scheduleSave("t1", [seg("t1", "settled")]);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);

    expect(contentsOf("t1").at(-1)).toEqual(["settled"]);
    expect(contentsOf("t2")).toEqual([["b1"], ["b2"]]);
  });

  it("收尾保存之后新登记的流式保存仍照常节流落盘", async () => {
    scheduleStreamingSave("t1", [seg("t1", "v1")]);
    scheduleStreamingSave("t1", [seg("t1", "v2")]);
    scheduleSave("t1", [seg("t1", "settled")]);
    scheduleStreamingSave("t1", [seg("t1", "next")]);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);

    expect(contentsOf("t1")).toEqual([["v1"], ["settled"], ["next"]]);
  });
});
