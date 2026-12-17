/**
 * 「关闭空闲对话」：逐个走 `closeTabInGroup`（照常收 Agent 终端、丢空对话、取消前置），
 * 关完等视图卸载后立刻释放这些对话的全量历史和渲染页，不等 60 s 的延时回收。
 */
import { FRONTEND_LOG_LEVEL } from "../../../platform/frontendLogConstants";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import { releaseThreadHistoryNow } from "../keep-alive/historyRelease";
import { idleClosableIds } from "./tabIdleRules";

export const IDLE_CLOSE_LOG_TAG = "[tab-idle-close]";

/** 关掉本栏的空闲标签；返回关掉的个数。 */
export function closeIdleTabs(groupId: string, ids?: readonly string[]): number {
  const targets = ids ?? idleClosableIds(useChatStore.getState(), groupId);
  if (targets.length === 0) return 0;
  for (const id of targets) useChatStore.getState().closeTabInGroup(groupId, id);
  logger.hostTrace(FRONTEND_LOG_LEVEL.INFO, IDLE_CLOSE_LOG_TAG, { count: targets.length });
  // 等 React 提交、视图卸载、占用解除之后再释放，否则会删掉还在屏幕上的段。
  setTimeout(() => void releaseThreadHistoryNow(targets), 0);
  return targets.length;
}
