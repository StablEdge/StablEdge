/**
 * chatPersistence：看不见的对话流式保存放宽到 5 s（Q-286 1c），看得见的保持 2 s。
 * 间隔由应用启动时注入的解析函数决定；没注入时一律 2 s（单测默认）。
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
  scheduleStreamingSave,
  setStreamSaveIntervalResolver,
  STREAM_SAVE_BACKGROUND_INTERVAL_MS,
  STREAM_SAVE_INTERVAL_MS,
} from "./chatPersistence";
import { markThreadHydrated, resetThreadHydration } from "./chatHydrationGate";
import { clearAccountScopeToken, installAccountScopeToken } from "../platform/accountScope";

const VISIBLE = "t-visible";
const HIDDEN = "t-hidden";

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

function savesOf(threadId: string): number {
  const saves = invokeCmdMock.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_MESSAGES_SAVE);
  return saves.filter(([, args]) => (args as { threadId: string }).threadId === threadId).length;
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
  markThreadHydrated(VISIBLE);
  markThreadHydrated(HIDDEN);
  invokeCmdMock.mockClear();
  vi.advanceTimersByTime(STREAM_SAVE_BACKGROUND_INTERVAL_MS * 2);
});

afterEach(() => {
  setStreamSaveIntervalResolver(null);
  resetChatPersistenceForTest();
  resetThreadHydration();
  clearAccountScopeToken();
  vi.useRealTimers();
});

describe("流式保存间隔按对话是否看得见区分", () => {
  it("没注入解析函数时一律 2 s", async () => {
    scheduleStreamingSave(HIDDEN, [seg(HIDDEN, "v1")]);
    scheduleStreamingSave(HIDDEN, [seg(HIDDEN, "v2")]);
    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);
    expect(savesOf(HIDDEN)).toBe(2);
  });

  it("看不见的对话尾随保存等满 5 s，看得见的 2 s 照旧", async () => {
    setStreamSaveIntervalResolver((threadId) =>
      threadId === VISIBLE ? STREAM_SAVE_INTERVAL_MS : STREAM_SAVE_BACKGROUND_INTERVAL_MS,
    );
    scheduleStreamingSave(VISIBLE, [seg(VISIBLE, "a1")]);
    scheduleStreamingSave(VISIBLE, [seg(VISIBLE, "a2")]);
    scheduleStreamingSave(HIDDEN, [seg(HIDDEN, "b1")]);
    scheduleStreamingSave(HIDDEN, [seg(HIDDEN, "b2")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(savesOf(VISIBLE)).toBe(1);
    expect(savesOf(HIDDEN)).toBe(1);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_INTERVAL_MS);
    expect(savesOf(VISIBLE)).toBe(2);
    expect(savesOf(HIDDEN)).toBe(1);

    await vi.advanceTimersByTimeAsync(STREAM_SAVE_BACKGROUND_INTERVAL_MS - STREAM_SAVE_INTERVAL_MS);
    expect(savesOf(HIDDEN)).toBe(2);
  });
});
