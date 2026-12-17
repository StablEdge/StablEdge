/**
 * 提示条上取消后台压缩（非阻断式上下文压缩设计 §5.4）。
 *
 * 先清暂存（提示条立即消失，之后到达的结果因找不到暂存而作废），再通知 sidecar 停掉任务：流内在途、
 * 轮后在跑、做完待认领三种都能取消。通知失败只记日志，结果仍会因暂存已清而作废。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useBackgroundCompactStore } from "./backgroundCompactStore";

export async function cancelBackgroundCompaction(
  threadId: string,
  compactionId: string,
): Promise<void> {
  useBackgroundCompactStore.getState().clear(threadId, compactionId);
  try {
    await invokeCmd(CMD.AGENT_WORKERS_CANCEL_COMPACTION, { threadId, compactionId });
  } catch (err) {
    logger.info(
      `取消后台压缩未送达 sidecar thread=${threadId} compaction=${compactionId} err=${String(err)}`,
    );
  }
}
