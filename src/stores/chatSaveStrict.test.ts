/**
 * 严格保存（撤回 / 改发 / 出错重试截断历史）：有基线时只发被撤段的增量，写完同时更新门禁 revision
 * 与增量基线，紧接着的常规保存仍走增量；与常规保存共用串行通道；撞锁不退回整段保存。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatSegment } from "../entities/chat/types";

const invokeCmdMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

import { CMD } from "../platform/commands";
import { THREAD_ERROR } from "../platform/threadErrorCodes";
import {
  clearAccountScopeToken,
  installAccountScopeToken,
  type AccountScopeToken,
} from "../platform/accountScope";
import { resetChatPersistenceForTest, saveThreadNow, scheduleSave } from "./chatPersistence";
import { PATCH_BUSY_BASE_DELAY_MS, PATCH_BUSY_MAX_RETRIES } from "./chatPatchRetry";
import {
  getThreadHydratedRevision,
  markThreadHydrated,
  resetThreadHydration,
} from "./chatHydrationGate";
import { saveThreadSegmentsStrict, StrictSaveNotHydratedError } from "./chatSaveStrict";

const T = "t1";
/** 撤回只截掉尾部两段，变化比例远低于增量上限。 */
const HISTORY_LENGTH = 10;
const KEPT_LENGTH = HISTORY_LENGTH - 2;
/** 足够覆盖全部撞锁退避的推进时长。 */
const ALL_BACKOFFS_MS = PATCH_BUSY_BASE_DELAY_MS * 2 ** (PATCH_BUSY_MAX_RETRIES + 1);
/** 超过常规保存的防抖窗口。 */
const PAST_DEBOUNCE_MS = 1000;

const TOKEN: AccountScopeToken = {
  authTenantId: "tenant-a",
  principalKey: "p2_test",
  storageTenantKey: "tenant-a",
  storageUserKey: "p2_test",
  generation: 1,
};

const busy = { code: THREAD_ERROR.THREAD_MESSAGES_BUSY, message: "database is busy" };

function numbered(content: string, seqNo: number): ChatSegment {
  return {
    id: `s${seqNo}`,
    threadId: T,
    turnId: `turn-${seqNo}`,
    seqNo,
    createdAt: 1,
    role: "assistant",
    segType: "assistant_final",
    content,
  };
}

const history = () =>
  Array.from({ length: HISTORY_LENGTH }, (_, i) => numbered(`m${i + 1}`, i + 1));
const kept = () => history().slice(0, KEPT_LENGTH);
const resent = () => [...kept(), numbered("resent", KEPT_LENGTH + 1)];
const callsOf = (cmd: string) => invokeCmdMock.mock.calls.filter(([c]) => c === cmd);

async function savedOnceAt(revision: number): Promise<void> {
  invokeCmdMock.mockResolvedValueOnce(revision);
  saveThreadNow(T, history());
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  resetChatPersistenceForTest();
  resetThreadHydration();
  installAccountScopeToken(TOKEN);
  markThreadHydrated(T);
  invokeCmdMock.mockReset();
  invokeCmdMock.mockResolvedValue(undefined);
});

afterEach(() => {
  resetChatPersistenceForTest();
  resetThreadHydration();
  clearAccountScopeToken();
  vi.useRealTimers();
});

describe("严格保存走增量", () => {
  it("有基线时只发被撤段的 id，写完更新门禁与基线，重发那次保存仍是增量", async () => {
    await savedOnceAt(10);
    invokeCmdMock.mockResolvedValueOnce(11);
    await saveThreadSegmentsStrict(T, kept(), TOKEN);

    const patches = callsOf(CMD.THREAD_MESSAGES_PATCH);
    expect(patches).toHaveLength(1);
    expect(patches[0]?.[1]).toMatchObject({
      upsertsJson: "[]",
      removedIds: [`s${HISTORY_LENGTH - 1}`, `s${HISTORY_LENGTH}`],
      expectedRevision: 10,
    });
    expect(getThreadHydratedRevision(T)).toBe(11);

    invokeCmdMock.mockResolvedValueOnce(12);
    saveThreadNow(T, resent());
    await vi.advanceTimersByTimeAsync(0);
    const next = callsOf(CMD.THREAD_MESSAGES_PATCH)[1]?.[1] as {
      upsertsJson: string;
      expectedRevision: number;
    };
    expect(next.expectedRevision).toBe(11);
    expect(JSON.parse(next.upsertsJson)).toHaveLength(1);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(getThreadHydratedRevision(T)).toBe(12);
  });

  it("没有基线时整段保存一次，之后的保存有了基线走增量", async () => {
    invokeCmdMock.mockResolvedValueOnce(5);
    await saveThreadSegmentsStrict(T, kept(), TOKEN);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(getThreadHydratedRevision(T)).toBe(5);

    invokeCmdMock.mockResolvedValueOnce(6);
    saveThreadNow(T, resent());
    await vi.advanceTimersByTimeAsync(0);
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(1);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
  });

  it("截断内容与基线相同时不写盘", async () => {
    await savedOnceAt(10);
    await saveThreadSegmentsStrict(T, history(), TOKEN);
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(0);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
  });
});

describe("严格保存的失败与串行", () => {
  it("撞锁用尽时抛错、不退回整段保存，基线保留，下一次仍按增量重发", async () => {
    await savedOnceAt(10);
    for (let i = 0; i <= PATCH_BUSY_MAX_RETRIES; i += 1) invokeCmdMock.mockRejectedValueOnce(busy);
    const strict = saveThreadSegmentsStrict(T, kept(), TOKEN);
    const rejected = expect(strict).rejects.toMatchObject(busy);
    await vi.advanceTimersByTimeAsync(ALL_BACKOFFS_MS);
    await rejected;
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(getThreadHydratedRevision(T)).toBe(10);

    invokeCmdMock.mockResolvedValueOnce(11);
    await saveThreadSegmentsStrict(T, kept(), TOKEN);
    const patches = callsOf(CMD.THREAD_MESSAGES_PATCH);
    expect(patches[patches.length - 1]?.[1]).toMatchObject({ expectedRevision: 10 });
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(getThreadHydratedRevision(T)).toBe(11);
  });

  it("在途期间到来的常规保存排在其后，以严格保存返回的 revision 写增量", async () => {
    await savedOnceAt(10);
    let settle: (revision: number) => void = () => {};
    invokeCmdMock.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          settle = resolve;
        }),
    );
    const strict = saveThreadSegmentsStrict(T, kept(), TOKEN);
    await vi.advanceTimersByTimeAsync(0);
    saveThreadNow(T, resent());
    await vi.advanceTimersByTimeAsync(0);
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(1);

    invokeCmdMock.mockResolvedValueOnce(12);
    settle(11);
    await strict;
    await vi.advanceTimersByTimeAsync(0);
    const patches = callsOf(CMD.THREAD_MESSAGES_PATCH);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.[1]).toMatchObject({ expectedRevision: 11 });
    expect(getThreadHydratedRevision(T)).toBe(12);
  });

  it("撤掉未触发的防抖保存，旧内容不会在截断之后写回", async () => {
    await savedOnceAt(10);
    const stale = history().map((segment) => ({ ...segment, content: `${segment.content}+` }));
    scheduleSave(T, stale);
    invokeCmdMock.mockResolvedValueOnce(11);
    await saveThreadSegmentsStrict(T, kept(), TOKEN);
    await vi.advanceTimersByTimeAsync(PAST_DEBOUNCE_MS);
    expect(callsOf(CMD.THREAD_MESSAGES_PATCH)).toHaveLength(1);
    expect(callsOf(CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
  });

  it("对话未完整水合时拒绝写盘", async () => {
    resetThreadHydration();
    await expect(saveThreadSegmentsStrict(T, kept(), TOKEN)).rejects.toBeInstanceOf(
      StrictSaveNotHydratedError,
    );
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });
});
