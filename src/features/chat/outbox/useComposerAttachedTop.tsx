import { useEffect, useMemo, type ReactNode } from "react";
import type { ChipHints } from "../../../components/Chat/chatInput/chipHints";
import { useChatStore } from "../../../stores/chatStore";
import { withPluginBindings } from "../../plugin-workspace/agentBindings";
import { QueuedMessages, useHasQueuedMessages } from "../queue";
import type { QueuedMessagesControls } from "../queue/useQueuedMessages";
import { loadThreadOutbox } from "./outboxLoad";
import { discardOutboxItem } from "./outboxSend";
import { UnsentMessages, useUnsentItems, type UnsentMessagesActions } from "./UnsentMessages";

/**
 * 输入框上沿（`ChatComposer.attachedTop`）：「未发出」条在前、预发送队列在后；都没有时返回
 * undefined，输入框保持不贴边的样式。打开对话时从宿主取一次未发出条目（Q-286-3）。
 *
 * - 重发：先删旧条目，再按原参数走一次输入框直接发送（新的用户段、新的条目）；生成中不可点。
 * - 编辑：原文、chip 与引用回填输入框后删掉条目；输入框已有草稿时接在后面。
 * - 删除：只删条目。
 */
export function useComposerAttachedTop(
  threadId: string | null,
  queued: QueuedMessagesControls,
  fillInput: (text: string, hints?: ChipHints) => void,
): ReactNode {
  const hasQueued = useHasQueuedMessages(threadId);
  const unsent = useUnsentItems(threadId);
  const sendMessage = useChatStore((state) => state.sendMessage);
  const streaming = useChatStore((state) =>
    threadId ? Boolean(state.streamingByThread[threadId]) : false,
  );

  useEffect(() => {
    if (threadId) void loadThreadOutbox(threadId);
  }, [threadId]);

  const actions = useMemo<UnsentMessagesActions>(
    () => ({
      canResend: !streaming,
      resend: (item) => {
        void discardOutboxItem(item);
        sendMessage(withPluginBindings({ ...item.options, threadId: item.threadId, outbox: true }));
      },
      edit: (item) => {
        void discardOutboxItem(item);
        fillInput(item.draftText, item.hints);
      },
      remove: (item) => void discardOutboxItem(item),
    }),
    [fillInput, sendMessage, streaming],
  );

  if (!threadId || (!hasQueued && unsent.length === 0)) return undefined;
  return (
    <>
      <UnsentMessages items={unsent} actions={actions} />
      {hasQueued && <QueuedMessages threadId={threadId} queue={queued} />}
    </>
  );
}
