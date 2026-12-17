/**
 * 对话被删除时停掉它名下还在计时的 `sleep`：否则到点后会去唤醒一个已经不存在的对话。
 *
 * sidecar 的登记表不知道对话被删（宿主 `thread_delete` 不通知 sidecar），这里复用提示条 ✕ 的同一条
 * 中止通道（`agent_cancel_subagent`）；sidecar 收到后撤回登记，不再送达。只看对话列表里消失的对话，
 * 且只停 kind=sleep 的登记，子代理 / 终端 / CI 等待照旧。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useBackgroundSubagentStore } from "./backgroundSubagentStore";
import { SLEEP_JOB_KIND } from "./terminalBackground";

/** 停掉某个对话名下所有在计时的 sleep；返回发出的中止请求数。 */
export function cancelThreadSleeps(threadId: string): number {
  const running = useBackgroundSubagentStore.getState().byThread[threadId]?.running ?? [];
  const sleeps = running.filter((job) => job.kind === SLEEP_JOB_KIND);
  for (const job of sleeps) {
    invokeCmd(CMD.AGENT_CANCEL_SUBAGENT, { threadId, workerId: job.worker_id }).catch(
      (error: unknown) => logger.warn("cancel sleep of deleted thread failed:", error),
    );
  }
  return sleeps.length;
}

/** 监听对话列表：有对话被删掉时停掉它的 sleep。返回取消订阅。 */
export function installSleepThreadCleanup(): () => void {
  let previous = useChatStore.getState().threads;
  return useChatStore.subscribe((state) => {
    const current = state.threads;
    if (current === previous) return;
    const alive = new Set(current.map((thread) => thread.id));
    for (const thread of previous) {
      if (!alive.has(thread.id)) cancelThreadSleeps(thread.id);
    }
    previous = current;
  });
}
