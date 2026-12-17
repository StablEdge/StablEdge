/**
 * chatPersistence：增量写盘撞锁（THREAD_MESSAGES_BUSY）时保留基线、退避重发增量，
 * 退避用尽也不退回整段保存（由保存失败重试稍后仍按增量重发）；增量被拒（PATCH_UNSUPPORTED）
 * 仍退回整段保存。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatSegment } from "../entities/chat/types";

const invokeCmdMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import { CMD } from "../platform/commands";
import { ERROR_CODE } from "../platform/errorCodes";
import { THREAD_ERROR } from "../platform/threadErrorCodes";
import { onThreadSaveFailed, resetChatPersistenceForTest, saveThreadNow } from "./chatPersistence";
import { PATCH_BUSY_BASE_DELAY_MS, PATCH_BUSY_MAX_RETRIES } from "./chatPatchRetry";
import {
  getThreadHydratedRevision,
  isThreadHydrated,
  markThreadHydrated,
  resetThreadHydration,
} from "./chatHydrationGate";
import { clearAccountScopeToken, installAccountScopeToken } from "../platform/accountScope";

/** 足够覆盖全部退避的推进时长（各次退避之和的上界）。 */
const ALL_BACKOFFS_MS = PATCH_BUSY_BASE_DELAY_MS * 2 ** (PATCH_BUSY_MAX_RETRIES + 1);

const busy = { code: THREAD_ERROR.THREAD_MESSAGES_BUSY, message: "database is busy" };
const unsupported = {
  code: ERROR_CODE.THREAD_OP_FAILED,
  message: "thread_messages_patch.unsupported: THREAD_MESSAGES_PATCH_UNSUPPORTED: MissingId",
};

function numbered(content: string, seqNo: number): ChatSegment {
  return {
    id: `s${seqNo}`,
    threadId: "t1",
    turnId: "turn-t1",
    seqNo,
    createdAt: 1,
    role: "assistant",
    segType: "assistant_final",
    content,
  };
}

const history = () => Array.from({ length: 4 }, (_, i) => numbered(`m${i + 1}`, i + 1));
const callsOf = (cmd: string) => invokeCmdMock.mock.calls.filter(([c]) => c === cmd);

async function savedOnceAt(revision: number): Promise<void> {
  invokeCmdMock.mockResolvedValueOnce(revision);
  saveThreadNow("t1", history());
  await vi.advanceTimersByTimeAsync(0);
}

function editOne(): void {
  const next = history();
  next[2] = numbered("m3-edited", 3);
  saveThreadNow("t1", next);
}

beforeEach(() => {
  vi.useFakeTimers();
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
  invokeCmdMock.mockReset();
  invokeCmdMock.mockResolvedValue(undefined);
});

afterEach(() => {
  resetChatPersistenceForTest();
  resetThreadHydration();
  clearAccountScopeToken();
  vi.useRealTimers();
});

describe("增量写盘撞锁", () => {
  it("locked 时不调 THREAD_MESSAGES_SAVE，退避后重发同一份增量", async () => {
    await savedOnceAt(10);
    invokeCmdMock.mockRejectedValueOnce(busy);
    invokeCmdMock.mockResolvedValueOnce(11);
    editOne();
    await vi.advanceTimersByTimeAsync(0);
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(PATCH_BUSY_BASE_DELAY_MS);
    const patches = callsOf(CMD.THREAD_MESSAGES_PATCH);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.[1]).toEqual(patches[0]?.[1]);
    expect(patches[1]?.[1]).toMatchObject({ expectedRevision: 10 });
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(getThreadHydratedRevision("t1")).toBe(11);
  });

  it("退避用尽也不退回完整保存：保留基线，保存失败重试时仍发同一份增量", async () => {
    await savedOnceAt(10);
    for (let i = 0; i <= PATCH_BUSY_MAX_RETRIES; i += 1) invokeCmdMock.mockRejectedValueOnce(busy);
    invokeCmdMock.mockResolvedValueOnce(12);
    editOne();
    await vi.advanceTimersByTimeAsync(ALL_BACKOFFS_MS);
    const patches = callsOf(CMD.THREAD_MESSAGES_PATCH);
    expect(patches).toHaveLength(PATCH_BUSY_MAX_RETRIES + 2);
    expect(patches[PATCH_BUSY_MAX_RETRIES + 1]?.[1]).toEqual(patches[0]?.[1]);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(getThreadHydratedRevision("t1")).toBe(12);
  });

  it("两轮都撞锁：撤销保存放行并通知，始终不发完整保存", async () => {
    const failed = vi.fn();
    const unsubscribe = onThreadSaveFailed(failed);
    await savedOnceAt(10);
    invokeCmdMock.mockRejectedValue(busy);
    editOne();
    await vi.advanceTimersByTimeAsync(ALL_BACKOFFS_MS * 2);
    unsubscribe();
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength((PATCH_BUSY_MAX_RETRIES + 1) * 2);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(failed).toHaveBeenCalledWith("t1", busy);
    expect(isThreadHydrated("t1")).toBe(false);
  });

  it("增量被拒（UNSUPPORTED）时不重试，仍退回完整保存", async () => {
    await savedOnceAt(10);
    invokeCmdMock.mockRejectedValueOnce(unsupported);
    invokeCmdMock.mockResolvedValueOnce(12);
    editOne();
    await vi.advanceTimersByTimeAsync(ALL_BACKOFFS_MS);
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(1);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(2);
    expect(getThreadHydratedRevision("t1")).toBe(12);
  });
});
