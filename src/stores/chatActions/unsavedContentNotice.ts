/**
 * 「有未落盘内容」提示：沿用保存失败的错误条（`THREAD_SAVE_FAILED`，文案「对话保存失败，但内容
 * 还在；下次发送时会自动补存」），不另起组件、图标或按钮。再次发送前的完整水合会把内存里的
 * 内容合并回库并补存。
 */
import { createDabErrorDetail } from "../../entities/errors";
import { withErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { THREAD_SAVE_ERROR_CODE } from "../../features/chat/render-window/pageContract";
import type { ChatState } from "../chatState";

/** 只进诊断报告；错误条显示的是目录里 `THREAD_SAVE_FAILED` 的文案。 */
const UNSAVED_CONTENT_MESSAGE = "对话有内容尚未写入本地数据库；再次发送时会自动补存";

/** 该对话是否已挂着保存失败的错误条（本模块的提示或真正的保存失败）。 */
export function hasThreadSaveNotice(
  state: Pick<ChatState, "errorNoticeByThread">,
  threadId: string,
): boolean {
  return state.errorNoticeByThread[threadId]?.detail.code === THREAD_SAVE_ERROR_CODE;
}

/** 该对话已挂着保存失败的错误条时不重建（避免流式期间每个节流窗口都刷一次状态）。 */
export function unsavedContentNoticePatch(
  state: Pick<ChatState, "errorNoticeByThread">,
  threadId: string,
): Partial<ChatState> {
  if (hasThreadSaveNotice(state, threadId)) return {};
  const detail = createDabErrorDetail(THREAD_SAVE_ERROR_CODE, UNSAVED_CONTENT_MESSAGE, {
    retryable: false,
  });
  return { errorNoticeByThread: withErrorNotice(state.errorNoticeByThread, { threadId, detail }) };
}

/**
 * 水合成功、内存已并回并补存后撤掉本模块挂的提示。只认本模块的诊断文本：真正的保存失败
 * 错误条（`onThreadSaveFailed`）不在这里撤。
 */
export function clearUnsavedContentNoticePatch(
  state: Pick<ChatState, "errorNoticeByThread">,
  threadId: string,
): Partial<ChatState> {
  const notice = state.errorNoticeByThread[threadId];
  if (notice?.detail.code !== THREAD_SAVE_ERROR_CODE) return {};
  if (notice.detail.message !== UNSAVED_CONTENT_MESSAGE) return {};
  const errorNoticeByThread = { ...state.errorNoticeByThread };
  delete errorNoticeByThread[threadId];
  return { errorNoticeByThread };
}
