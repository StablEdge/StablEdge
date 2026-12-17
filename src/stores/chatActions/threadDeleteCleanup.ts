/**
 * 对话被删除后，清掉前端只按 thread 记的本地状态（从 `threadActions.deleteThread` 拆出）：
 * 排队消息（含插话中的项）、按 thread 的模型 / 思考记录（避免持久化表无界增长）、输入框草稿
 * （Q-286-3，落盘与内存副本都删，不再等条数上限淘汰）。删项目时逐个删对话，同样走这里。
 */
import { forgetComposerDraft } from "../../features/chat/draft/composerDraftStorage";
import { useModelStore } from "../modelStore";
import { useQueuedMessageStore } from "../queuedMessageStore";

export function forgetDeletedThreadLocals(threadId: string): void {
  useQueuedMessageStore.getState().clearAll(threadId);
  useModelStore.getState().forgetThread(threadId);
  forgetComposerDraft(threadId);
}
