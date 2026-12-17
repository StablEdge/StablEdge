/**
 * 关闭对话标签时收掉这条对话的 Agent 常驻终端。
 *
 * 关闭标签不打断在途流（流仍在后台跑，可能还在用终端），所以只在该对话没有
 * 在途流时才收；在途流的终端交给宿主的空闲回收。用户自己开的终端不受影响。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";

export function closeAgentTerminalsOnTabClose(threadId: string, streaming: boolean): void {
  if (streaming) return;
  void invokeCmd(CMD.TERMINAL_CLOSE_AGENT_THREAD, { threadId }).catch((error: unknown) => {
    logger.warn("closeAgentTerminalsOnTabClose failed:", error);
  });
}
