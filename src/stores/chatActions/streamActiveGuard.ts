/**
 * 「对话是否还有活动流」以 Host 为准的判定。
 *
 * 前端的 `streamingByThread` 在收到终止帧时就清掉了，可 Host 的流槽要等 `agent_send_message`
 * 收尾（落 tracker、写结束日志）后才释放；这段窗口里再发会被 `AGENT_THREAD_STREAM_ACTIVE`
 * 拒掉。程序化发送方（来信、子代理结论、预发送队列）在认领 / 取出前后都先问一次 Host。
 */
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

/**
 * Host 上该对话是否仍登记着活动流（含 `cancelling`）。
 *
 * 查询失败按「不忙」处理：这只是发送前的预判，真撞上时 `agent_send_message` 仍会以
 * `AGENT_THREAD_STREAM_ACTIVE` 拒绝、由发送方软拒绝后退避重投；若失败按「忙」处理，
 * Host 命令持续不可用时来信与结论会永远投不出去。
 */
export async function hostThreadBusy(threadId: string): Promise<boolean> {
  try {
    const streams = await invokeCmd(CMD.AGENT_ACTIVE_STREAMS);
    return Array.isArray(streams) && streams.some((stream) => stream.thread_id === threadId);
  } catch (error) {
    logger.warn(`[send] 查询 Host 活动流失败，按空闲处理 thread=${threadId}:`, error);
    return false;
  }
}

/**
 * Host 上 `streamId` 这条流是否仍登记着（含 `cancelling`）。用于发送方等确认超时后求证本轮
 * 其实已经在跑；查询失败按「不在跑」处理，调用方保持原有的未送达逻辑。
 */
export async function hostStreamRunning(streamId: string): Promise<boolean> {
  try {
    const streams = await invokeCmd(CMD.AGENT_ACTIVE_STREAMS);
    return Array.isArray(streams) && streams.some((stream) => stream.stream_id === streamId);
  } catch (error) {
    logger.warn(`[send] 查询 Host 活动流失败，按未在跑处理 stream=${streamId}:`, error);
    return false;
  }
}

/** `agent_send_message` 因该对话已有活动流而拒绝（流槽未注册，本轮没有发出）。 */
export function isThreadStreamActiveError(error: unknown): boolean {
  return CommandError.is(error) && error.code === ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE;
}
