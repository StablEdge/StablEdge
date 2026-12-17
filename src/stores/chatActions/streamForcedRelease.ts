/**
 * 前端强制复位 streaming 时通知宿主（Q-286-3 方案 A，补充宿主判活回收）。
 *
 * 终止帧到了、收尾却没清掉 streaming 时，`streamRecovery` 会强制复位本地状态。这时宿主那条
 * 流可能还占着流槽（sidecar 发完终止帧不断开、收尾写库卡住），下一条消息会撞上
 * `AGENT_THREAD_STREAM_ACTIVE`。这里顺手请宿主中止本轮，让读循环尽早退出、注销流槽。
 *
 * 只对真实终止帧触发：看门狗 / 取消未命中两条路径本来就是宿主已经没有这条流才本地收尾，
 * 再发中止只会在宿主留一个用不上的 tombstone。
 */
import { CMD } from "../../platform/commands";
import { SSE_TYPE_DONE, SSE_TYPE_ERROR } from "../../platform/events";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

/** 这些来源说明宿主刚转发完终止帧，流槽可能还没注销。 */
const HOST_MAY_HOLD_SLOT_VIA: ReadonlySet<string> = new Set([SSE_TYPE_DONE, SSE_TYPE_ERROR]);

/** 记录强制复位；来源是真实终止帧时，再不等结果地请宿主中止本轮。 */
export function reportForcedRelease(threadId: string, streamId: string, via: string): void {
  logger.error(
    `[stream] 收尾后 streaming 仍未清除，强制复位 thread=${threadId} stream=${streamId} via=${via}`,
  );
  if (!HOST_MAY_HOLD_SLOT_VIA.has(via)) return;
  // 不带停止原因：终止帧已转发，本轮结局已定，宿主只需退出读循环、注销流槽。
  void (async () => {
    try {
      await invokeCmd(CMD.AGENT_ABORT_STREAM, { streamId });
    } catch (error: unknown) {
      logger.warn(`[stream] 强制复位后通知宿主中止失败 stream=${streamId}:`, error);
    }
  })();
}
