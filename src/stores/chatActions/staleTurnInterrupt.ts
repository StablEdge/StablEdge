/**
 * 打开对话时补一条「上一轮跑到一半应用就退出了」的错误条。
 *
 * 宿主中断记录仍是 `running` 而这条对话没有在途流，说明上次应用在一轮进行中退出。
 * 宿主把那一行改记为 `app_exit` 并只返回一次；错误条照常经工厂生成，再由
 * errorNoticeSync 上报给宿主，conversation status 便能返回与「复制详情」一致的 error。
 */
import { createDabErrorDetail, LOCAL_ERROR_CODE } from "../../entities/errors";
import { withErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import {
  captureAccountScopeToken,
  isCurrentAccountScopeGeneration,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import type { ChatGet, ChatSet } from "./actionTypes";

export const STALE_TURN_INTERRUPT_MESSAGE = "上一轮进行到一半应用退出，这一轮没有完成";

function isBusy(get: ChatGet, threadId: string): boolean {
  const state = get();
  // 子代理线程的流挂在父线程上；已有错误条时保留原条，不用退出提示覆盖。
  return (
    Boolean(state.streamingByThread[threadId]) ||
    Boolean(state.subagentTabs?.[threadId]) ||
    Boolean(state.errorNoticeByThread[threadId])
  );
}

export async function settleStaleTurnInterrupt(
  set: ChatSet,
  get: ChatGet,
  threadId: string,
  generation: number,
): Promise<void> {
  if (isBusy(get, threadId)) return;
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  try {
    const stale = await invokeCmd(CMD.THREAD_TURN_INTERRUPT_SETTLE_STALE, {
      threadId,
      scopeToken,
    });
    if (!stale || !isCurrentAccountScopeGeneration(generation)) return;
    if (get().streamingByThread[threadId]) return;
    const detail = createDabErrorDetail(
      LOCAL_ERROR_CODE.TURN_INTERRUPTED_APP_EXIT,
      STALE_TURN_INTERRUPT_MESSAGE,
      { retryable: false },
    );
    set((state) => ({
      errorNoticeByThread: withErrorNotice(state.errorNoticeByThread, {
        threadId,
        detail,
        streamId: stale.assistant_turn_id,
        createdAt: stale.at_ms,
      }),
    }));
  } catch (error) {
    // 不经 platform/log：部分加载测试只 mock 了它的一部分；补条失败不影响打开对话。
    console.warn("[chat:stale-turn-interrupt]", error);
  }
}
