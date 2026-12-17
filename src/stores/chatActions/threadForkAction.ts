import type { ChatState } from "../chatState";
import { createThreadId } from "../chatIds";
import { createDabErrorDetail, LOCAL_ERROR_CODE } from "../../entities/errors";
import { withErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { UI_MODE_TASK } from "../../entities/chat/modeTiers";
import { isTurnOfStream, streamRootTurnId } from "../../entities/chat/userSteer";
import { tChat } from "../../i18n/t";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { useModelStore, resolveThreadModelKey, resolveThreadThinking } from "../modelStore";
import { useThreadWorktreeStore } from "../../features/thread-worktree/threadWorktreeStore";
import { inheritThreadAccessScope } from "../../api/threadAccessScope";
import { inheritThreadSafety } from "../../api/threadSafety";
import type { ChatGet, ChatSet } from "./actionTypes";
import { sortThreadsForSidebar } from "./threadList";
import { findActiveHarnessPlan, toThread } from "./threadActionSupport";
import { resolveThreadDisplayTitle } from "./threadTitle";

export const THREAD_FORK_ERROR_CODE = LOCAL_ERROR_CODE.THREAD_FORK_FAILED;

type ForkState = Pick<
  ChatState,
  "threads" | "streamingByThread" | "segmentsByThread" | "modeByThread"
>;
export type ThreadForkBlocker = "missing" | "channel" | "streaming" | "task" | "activePlan";

/**
 * 是否显示分叉入口：只看廉价条件，适合渲染期订阅。
 * 进行中的 Complex 任务要扫 segment，留到点击时由 {@link threadForkBlocker} 判定。
 */
export function canOfferThreadFork(
  state: Omit<ForkState, "segmentsByThread">,
  threadId: string | null | undefined,
): boolean {
  return Boolean(threadId) && quickBlocker(state, threadId as string) === null;
}

function quickBlocker(
  state: Omit<ForkState, "segmentsByThread">,
  threadId: string,
): ThreadForkBlocker | null {
  if (!state.threads.some((thread) => thread.id === threadId)) return "missing";
  if (threadId.startsWith("channel-")) return "channel";
  if (state.modeByThread[threadId] === UI_MODE_TASK) return "task";
  return null;
}

/**
 * 整条对话分叉时的分叉点：序号最大的已结束 assistant 回合。
 * 对话仍在生成时跳过在途的那一轮（`streamingTurnId`），分叉到它之前。
 */
export function lastAssistantTurnId(
  segments: ChatState["segmentsByThread"][string],
  streamingTurnId?: string | null,
): string | null {
  let last: (typeof segments)[number] | null = null;
  for (const segment of segments) {
    if (segment.role !== "assistant" || !segment.turnId) continue;
    if (isTurnOfStream(segment.turnId, streamRootTurnId(streamingTurnId))) continue;
    if (!last || segment.seqNo > last.seqNo) last = segment;
  }
  return last?.turnId ?? null;
}

/**
 * 从 `anchorTurnId` 分叉的阻断原因；null 表示可以分叉。
 * 在途回合不能作为分叉点；进行中的 Complex 任务只在落进复制范围时才阻断。
 */
export function threadForkBlocker(
  state: ForkState,
  threadId: string,
  anchorTurnId: string,
): ThreadForkBlocker | null {
  const quick = quickBlocker(state, threadId);
  if (quick) return quick;
  const streamingRoot = streamRootTurnId(state.streamingByThread[threadId]?.turnId);
  if (isTurnOfStream(anchorTurnId, streamingRoot)) return "streaming";
  const segments = state.segmentsByThread[threadId] || [];
  const cutoff = Math.max(
    -Infinity,
    ...segments.filter((s) => s.turnId === anchorTurnId).map((s) => s.seqNo),
  );
  if (findActiveHarnessPlan(segments.filter((s) => s.seqNo <= cutoff))) return "activePlan";
  return null;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return tChat("fork.failed");
}

export function reportForkFailure(set: ChatSet, threadId: string, message: string) {
  const detail = createDabErrorDetail(THREAD_FORK_ERROR_CODE, message, { retryable: true });
  set((s) => ({
    errorNoticeByThread: withErrorNotice(s.errorNoticeByThread, { threadId, detail }),
  }));
}

/**
 * 新分叉沿用原标题、不加「分叉：」前缀（Q346）：侧栏已把 fork 挂在原对话下、带分叉图标，
 * 前缀只会挤掉被截断的标题。已有对话的标题不动。
 */
export function forkTitle(parentTitle: string): string {
  return parentTitle;
}

/**
 * 新对话继承原对话的文件访问范围（docs/events.md §2.61），必须在打开新对话之前做完。
 *
 * 宿主照抄原对话单独设的值，抄不成就把新对话固定成受限。命令失败表示连受限也没写进去：新对话
 * 不能就这样落到全局，所以删掉刚建的新对话并抛错，由调用方在原对话上提示重试。
 */
export async function inheritForkAccessScope(
  parentThreadId: string,
  newThreadId: string,
): Promise<void> {
  try {
    await inheritThreadAccessScope(parentThreadId, newThreadId);
  } catch (error) {
    logger.warn(`[fork] 访问范围没继承上，撤销新对话 thread=${newThreadId}:`, error);
    await invokeCmd(CMD.THREAD_DELETE, {
      id: newThreadId,
      scopeToken: requireAccountScopeToken(),
    }).catch((cleanup: unknown) =>
      logger.warn(`[fork] 撤销新对话失败 thread=${newThreadId}:`, cleanup),
    );
    throw new Error(tChat("fork.scopeInheritFailed"), { cause: error });
  }
}

/**
 * 宿主写好的新对话插进列表并打开；模式、模型与安全确认档沿用 `parentThreadId`。
 * 调用前先 `await inheritForkAccessScope(...)`：访问范围没继承好不打开新对话。
 */
export function openForkedThread(
  set: ChatSet,
  get: ChatGet,
  row: Parameters<typeof toThread>[0],
  parentThreadId: string,
): void {
  const thread = toThread(row);
  const id = thread.id;
  const modelState = useModelStore.getState();
  modelState.ensureThreadPinned(id, {
    modelKey: resolveThreadModelKey(modelState, parentThreadId),
    enableThinking: resolveThreadThinking(modelState, parentThreadId),
  });
  // 安全确认档在宿主：只复制原对话的桌面显式档，不复制手机放宽（手机安全档契约 §7.13）。
  // 结果经事件进镜像；失败只记日志，新对话按全局默认执行（更安全的一侧）。
  void inheritThreadSafety(parentThreadId, id).catch((error: unknown) =>
    logger.warn("[fork] thread safety inherit failed", error),
  );
  const parentMode = get().modeByThread[parentThreadId];
  set((s) => ({
    threads: sortThreadsForSidebar([thread, ...s.threads.filter((t) => t.id !== id)]),
    ...(parentMode ? { modeByThread: { ...s.modeByThread, [id]: parentMode } } : {}),
  }));
  get().switchThread(id);
}

export function createForkThread(set: ChatSet, get: ChatGet): ChatState["forkThread"] {
  return async (threadId, anchorTurnId, options) => {
    const worktree = options?.worktree === true;
    const blocker = threadForkBlocker(get(), threadId, anchorTurnId);
    if (blocker) {
      logger.warn(`[fork] 拒绝分叉 thread=${threadId} reason=${blocker}`);
      if (blocker === "activePlan" || blocker === "streaming") {
        reportForkFailure(set, threadId, tChat(`fork.blocked.${blocker}`));
      }
      return null;
    }
    const parent = get().threads.find((thread) => thread.id === threadId);
    const id = createThreadId();
    try {
      const row = await invokeCmd(CMD.THREAD_FORK, {
        request: {
          parentThreadId: threadId,
          newThreadId: id,
          anchorTurnId,
          title: forkTitle(resolveThreadDisplayTitle(parent?.title ?? "")),
          worktree,
        },
        scopeToken: requireAccountScopeToken(),
      });
      await inheritForkAccessScope(threadId, id);
      // 切过去前同步工作树列表，工作树条、文件树与 Git 面板才会跟对目录。
      // 给模型的工作树说明不靠这里：sidecar 由 head 的 scope 自行判断进出。
      await useThreadWorktreeStore.getState().refresh();
      openForkedThread(set, get, row, threadId);
      return id;
    } catch (error) {
      logger.warn(`[fork] 分叉失败 thread=${threadId}:`, error);
      reportForkFailure(set, threadId, errorMessage(error));
      return null;
    }
  };
}
