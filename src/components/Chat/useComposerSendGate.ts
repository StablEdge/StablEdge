/**
 * 输入框发送前的门禁：先等进行中的撤回落定，再判断回答进行中（可排队则排队）、附件复制中、
 * 图片未落盘、推理被禁用等拦截条件。从 `useComposerHandlers` 拆出，判定与日志保持原样。
 */
import { useCallback, useRef } from "react";
import { NEW_THREAD_DRAFT_KEY } from "../../features/chat/draft/constants";
import { usePasteNoticeStore } from "../../features/chat/composer/pasteNotice";
import { logger } from "../../platform/log";
import { settleTurnWithdrawalOnce } from "../../stores/turnWithdrawalStore";
import type { AttachedFile } from "./chatInput";
import { isImageFile } from "./fileKindUtils";

interface ComposerSendGateParams {
  threadId?: string | null;
  isStreaming: boolean;
  isCopyingFiles: boolean;
  inferenceBlocked: boolean;
  /** 提供时，回答进行中改为排队而不是拦下。 */
  onQueue?: unknown;
}

/**
 * 返回发送前的放行判定：`null` 表示本次不发；否则为是否改走排队（`true`）还是直接发送。
 */
export function useComposerSendGate({
  threadId,
  isStreaming,
  isCopyingFiles,
  inferenceBlocked,
  onQueue,
}: ComposerSendGateParams) {
  const awaitingWithdrawalRef = useRef(false);

  return useCallback(
    async (liveFiles: AttachedFile[]): Promise<boolean | null> => {
      // 撤回未落定：成功则流已停、直接发；失败则这一轮已恢复，不再重复发出。
      const withdrawal = settleTurnWithdrawalOnce(threadId, awaitingWithdrawalRef);
      if (withdrawal && !(await withdrawal)) return null;
      const streaming = isStreaming && !withdrawal;
      const queueing = streaming && Boolean(onQueue);
      // 图片还没落盘（粘贴后 base64 编码未完成）就发出去，气泡里会是一张空图片。
      const imagePending = liveFiles.some((f) => isImageFile(f.name) && !f.path);
      if ((streaming && !queueing) || isCopyingFiles || imagePending || inferenceBlocked) {
        // 有内容却被门禁拦下必须留痕：这是"点了发送毫无反应"最常见的静默点。
        logger.warn(
          `[send] composer 门禁拦截 thread=${threadId ?? "<draft>"} streaming=${isStreaming} copying=${isCopyingFiles} imagePending=${imagePending} blocked=${inferenceBlocked}`,
        );
        // 图片未落盘时界面上本来没有任何反馈：提示「还在处理」，图片处理结束（含超时）时自动撤掉。
        if (imagePending) {
          usePasteNoticeStore.getState().reportImagePending(threadId || NEW_THREAD_DRAFT_KEY);
        }
        return null;
      }
      return queueing;
    },
    [threadId, isStreaming, isCopyingFiles, inferenceBlocked, onQueue],
  );
}
