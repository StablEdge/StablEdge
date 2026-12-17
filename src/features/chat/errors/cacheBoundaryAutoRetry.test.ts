/**
 * 缓存边界预持久化失败的自动重试：同一用户轮只重跑一次，别的码、不可重试或登记不在的不动。
 */
import { describe, expect, it, vi } from "vitest";
import { createDabErrorDetail, decideDabError } from "../../../entities/errors";
import { LOCAL_ERROR_CODE } from "../../../entities/errors/localErrorCodes";
import type { ChatErrorNotice } from "../../../stores/chatState";
import {
  CACHE_BOUNDARY_AUTO_RETRY_MAX,
  createCacheBoundaryAutoRetry,
  type CacheBoundaryAutoRetryDeps,
} from "./cacheBoundaryAutoRetry";

vi.mock("../../../stores/chatStore", () => ({ useChatStore: { subscribe: vi.fn() } }));
vi.mock("./turnRetry", () => ({ retryFailedTurn: vi.fn() }));
vi.mock("./turnRetryRegistry", () => ({ rememberedTurnFor: vi.fn(() => null) }));

const T = "thread-cache-boundary";
const USER_TURN = "turn-user-1";
const NEXT_USER_TURN = "turn-user-2";

function notice(
  streamId: string,
  code: string = LOCAL_ERROR_CODE.CACHE_BOUNDARY_PERSIST_FAILED,
  retryable = true,
): ChatErrorNotice {
  const detail = createDabErrorDetail(code, "cache boundary failed", { retryable });
  return { detail, decision: decideDabError(detail), streamId, createdAt: 1 };
}

function harness(userTurnByStream: Record<string, string | null>) {
  const retry = vi.fn<CacheBoundaryAutoRetryDeps["retry"]>(async () => true);
  const pending: Array<() => void> = [];
  const onNotices = createCacheBoundaryAutoRetry({
    retry,
    userTurnOf: (_threadId, streamId) => userTurnByStream[streamId] ?? null,
    schedule: (run) => pending.push(run),
  });
  const flush = () => pending.splice(0).forEach((run) => run());
  return { retry, onNotices, flush };
}

describe("cache boundary auto retry", () => {
  it("retries a new cache boundary notice once, after the store update", () => {
    const { retry, onNotices, flush } = harness({ s1: USER_TURN });
    onNotices({ [T]: notice("s1") }, {});
    expect(retry).not.toHaveBeenCalled();
    flush();
    expect(retry).toHaveBeenCalledTimes(CACHE_BOUNDARY_AUTO_RETRY_MAX);
    expect(retry).toHaveBeenCalledWith(T);
  });

  it("does not retry the same user turn again when the rerun fails too", () => {
    const { retry, onNotices, flush } = harness({ s1: USER_TURN, s2: USER_TURN });
    const first = { [T]: notice("s1") };
    onNotices(first, {});
    const second = { [T]: notice("s2") };
    onNotices(second, first);
    flush();
    expect(retry).toHaveBeenCalledTimes(CACHE_BOUNDARY_AUTO_RETRY_MAX);
  });

  it("counts again for a later user turn", () => {
    const { retry, onNotices, flush } = harness({ s1: USER_TURN, s3: NEXT_USER_TURN });
    const first = { [T]: notice("s1") };
    onNotices(first, {});
    onNotices({ [T]: notice("s3") }, first);
    flush();
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("ignores other codes, non-retryable frames, unregistered turns and unchanged notices", () => {
    const { retry, onNotices, flush } = harness({ s1: USER_TURN, s2: USER_TURN, s4: null });
    onNotices({ [T]: notice("s1", LOCAL_ERROR_CODE.THREAD_SAVE_FAILED) }, {});
    onNotices({ [T]: notice("s2", LOCAL_ERROR_CODE.CACHE_BOUNDARY_PERSIST_FAILED, false) }, {});
    onNotices({ [T]: notice("s4") }, {});
    const same = { [T]: notice("s1") };
    onNotices(same, same);
    flush();
    expect(retry).not.toHaveBeenCalled();
  });

  it("swallows a failing retry", async () => {
    const { retry, onNotices, flush } = harness({ s1: USER_TURN });
    retry.mockRejectedValueOnce(new Error("boom"));
    onNotices({ [T]: notice("s1") }, {});
    expect(() => flush()).not.toThrow();
    await Promise.resolve();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
