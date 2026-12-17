import { useEffect } from "react";
import { composerHasPendingAttachments, markThreadComposerPending } from "./threadKeepAlive";

/** 对话视图登记输入框是否有还没落定的附件；有就不因保活上限被卸载（见 threadKeepAlive）。 */
export function useThreadComposerPending(
  threadId: string | null | undefined,
  copyingFiles: boolean,
  attachedFiles: readonly { path: string }[],
): void {
  const pending = composerHasPendingAttachments(copyingFiles, attachedFiles);
  useEffect(() => {
    if (!threadId) return;
    markThreadComposerPending(threadId, pending);
    return () => markThreadComposerPending(threadId, false);
  }, [pending, threadId]);
}
