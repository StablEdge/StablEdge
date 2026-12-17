import type { ChatState } from "../chatState";
import { createThreadId } from "../chatIds";
import { isSubagentThreadId, subagentThreadId } from "../../entities/chat/workerTypes";
import type { WorkerInfo } from "../../entities/chat/workerTypes";
import { isTurnOfStream, streamRootTurnId } from "../../entities/chat/userSteer";
import { tChat } from "../../i18n/t";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { flushThreadSave } from "../chatPersistence";
import { isThreadHydrated } from "../chatHydrationGate";
import type { ChatGet, ChatSet } from "./actionTypes";
import {
  errorMessage,
  inheritForkAccessScope,
  openForkedThread,
  reportForkFailure,
} from "./threadForkAction";
import { useThreadWorktreeStore } from "../../features/thread-worktree/threadWorktreeStore";

/** 子执行线跑完（成功、失败或取消）才能转成正式对话。 */
export function canPromoteSubagent(worker: WorkerInfo): boolean {
  return (
    Boolean(worker.parentThreadId) &&
    !isSubagentThreadId(worker.parentThreadId) &&
    worker.status !== "running" &&
    worker.status !== "pending" &&
    isSubagentThreadId(worker.instanceThreadId || subagentThreadId(worker.id))
  );
}

async function flushIfLoaded(get: ChatGet, threadId: string): Promise<void> {
  const segments = get().segmentsByThread[threadId];
  if (segments && isThreadHydrated(threadId)) await flushThreadSave(threadId, segments);
}

export function createPromoteSubagent(set: ChatSet, get: ChatGet): ChatState["promoteSubagent"] {
  return async (worker, dispatchTurnId) => {
    const parentThreadId = worker.parentThreadId;
    if (!parentThreadId || !canPromoteSubagent(worker)) return null;
    const subagentId = worker.instanceThreadId || subagentThreadId(worker.id);
    const anchorTurnId = worker.contextFork ? dispatchTurnId : null;
    const streamingRoot = streamRootTurnId(get().streamingByThread[parentThreadId]?.turnId);
    if (anchorTurnId && isTurnOfStream(anchorTurnId, streamingRoot)) {
      reportForkFailure(set, parentThreadId, tChat("worker.promoteBlockedStreaming"));
      return null;
    }
    const id = createThreadId();
    try {
      await flushIfLoaded(get, subagentId);
      if (anchorTurnId) await flushIfLoaded(get, parentThreadId);
      const row = await invokeCmd(CMD.THREAD_PROMOTE_SUBAGENT, {
        request: {
          subagentThreadId: subagentId,
          parentThreadId,
          newThreadId: id,
          title: tChat("worker.promoteThreadTitle", { title: worker.title }),
          workerId: worker.id,
          anchorTurnId,
        },
        scopeToken: requireAccountScopeToken(),
      });
      // 新对话的文件访问范围跟主对话；没继承好就撤销新对话（子执行线本身不动），不打开。
      await inheritForkAccessScope(parentThreadId, id);
      // 带记忆时继承了主对话历史，切过去前同步工作树列表，面板不沿用主对话的工作树目录。
      // 给模型的离开说明不靠这里：sidecar 由历史里的 head scope 自行判断。
      if (anchorTurnId) await useThreadWorktreeStore.getState().refresh();
      openForkedThread(set, get, row, parentThreadId);
      return id;
    } catch (error) {
      logger.warn(`[promote] 转换子执行线失败 worker=${worker.id}:`, error);
      reportForkFailure(set, parentThreadId, errorMessage(error));
      return null;
    }
  };
}
