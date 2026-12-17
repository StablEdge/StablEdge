/**
 * 缓存边界预持久化失败（`CACHE_BOUNDARY_PERSIST_FAILED`）的自动重试：同一轮只自动重跑一次。
 *
 * sidecar 在调模型之前就停了这一轮，错误帧带 `retryable=true`；这里不另做判定，直接走错误条
 * 「重试」同一条路（`retryFailedTurn`）：轮内执行过工具、有插话、换过账号、正在流式时它自己会拒绝，
 * 拒绝了错误条照常留给用户。次数按用户轮记：重跑仍失败就停下，不会循环。
 *
 * 由 `main.tsx` 在页面启动时装一次；不放进 chatStore 是为了不在 store 与 `turnRetry` 之间引入导入环。
 */
import { LOCAL_ERROR_CODE } from "../../../entities/errors/localErrorCodes";
import { logger } from "../../../platform/log";
import type { ChatErrorNotice } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import { retryFailedTurn } from "./turnRetry";
import { rememberedTurnFor } from "./turnRetryRegistry";

/** 同一用户轮因缓存边界失败最多自动重跑几次。 */
export const CACHE_BOUNDARY_AUTO_RETRY_MAX = 1;

const LOG_RETRY_SKIPPED = "[chat] 缓存边界失败的一轮没法原地重跑，错误条留给用户";
const LOG_RETRY_FAILED = "[chat] 缓存边界自动重试未能发起";

type NoticeMap = Readonly<Record<string, ChatErrorNotice | undefined>>;

export interface CacheBoundaryAutoRetryDeps {
  retry: (threadId: string) => Promise<boolean>;
  /** 错误条所属那一轮的用户轮 id；登记不在（续跑、换过账号等）时为 null。 */
  userTurnOf: (threadId: string, streamId: string) => string | null;
  /** 推迟到 store 这次更新的订阅者都跑完再重跑，避免在 subscribe 回调里嵌套 setState。 */
  schedule: (run: () => void) => void;
}

const defaultDeps: CacheBoundaryAutoRetryDeps = {
  retry: (threadId) => retryFailedTurn(threadId),
  userTurnOf: (threadId, streamId) => rememberedTurnFor(threadId, streamId)?.userTurnId ?? null,
  schedule: (run) => queueMicrotask(run),
};

async function runRetry(deps: CacheBoundaryAutoRetryDeps, threadId: string): Promise<void> {
  try {
    if (!(await deps.retry(threadId))) logger.info(LOG_RETRY_SKIPPED, { threadId });
  } catch (error: unknown) {
    logger.warn(LOG_RETRY_FAILED, { threadId, error });
  }
}

/** 返回的函数比较前后两份 `errorNoticeByThread`，新出现的缓存边界错误条按次数上限自动重跑。 */
export function createCacheBoundaryAutoRetry(overrides: Partial<CacheBoundaryAutoRetryDeps> = {}) {
  const deps: CacheBoundaryAutoRetryDeps = { ...defaultDeps, ...overrides };
  // 每个对话只记最近一轮的次数：换了用户轮就重新计数，对话数有多少条就最多多少条。
  const attemptsByThread = new Map<string, { userTurnId: string; attempts: number }>();

  function consider(threadId: string, notice: ChatErrorNotice) {
    if (notice.decision.code !== LOCAL_ERROR_CODE.CACHE_BOUNDARY_PERSIST_FAILED) return;
    if (!notice.decision.canRetry) return;
    const userTurnId = deps.userTurnOf(threadId, notice.streamId);
    if (!userTurnId) return;
    const record = attemptsByThread.get(threadId);
    const attempts = record?.userTurnId === userTurnId ? record.attempts : 0;
    if (attempts >= CACHE_BOUNDARY_AUTO_RETRY_MAX) return;
    attemptsByThread.set(threadId, { userTurnId, attempts: attempts + 1 });
    deps.schedule(() => void runRetry(deps, threadId));
  }

  return function onNotices(next: NoticeMap, previous: NoticeMap) {
    if (next === previous) return;
    for (const [threadId, notice] of Object.entries(next)) {
      if (notice && notice !== previous[threadId]) consider(threadId, notice);
    }
  };
}

/** 挂到 chatStore 上；返回卸载函数。 */
export function installCacheBoundaryAutoRetry(): () => void {
  const onNotices = createCacheBoundaryAutoRetry();
  return useChatStore.subscribe((state, previous) => {
    onNotices(state.errorNoticeByThread, previous.errorNoticeByThread);
  });
}
