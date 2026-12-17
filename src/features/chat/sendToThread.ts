/**
 * 以用户身份往某个对话发一条消息，不经过输入框：按该对话当前的模型 / 模式 / 思考设置发出，
 * 对话正在回答或模式切换中时进入预发送队列。输入框里的草稿不受影响。
 */
import { withPluginBindings } from "../plugin-workspace/agentBindings";
import { DEFAULT_CHAT_MODE } from "../../stores/chatState";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { resolveThreadEffort } from "../../stores/threadEffort";
import { useQueuedMessageStore, type QueuedSendOptions } from "../../stores/queuedMessageStore";

export type SendToThreadResult = "sent" | "queued";

export function sendToThread(threadId: string, content: string): SendToThreadResult {
  const chat = useChatStore.getState();
  const modelState = useModelStore.getState();
  const modelKey = resolveThreadModelKey(modelState, threadId);
  const options: QueuedSendOptions = {
    threadId,
    content,
    modelKey,
    chatMode: chat.modeByThread[threadId] || DEFAULT_CHAT_MODE,
    enableThinking: resolveThreadThinking(modelState, threadId),
    reasoningEffort: resolveThreadEffort(modelState, threadId, modelKey) || undefined,
  };
  const busy = Boolean(
    chat.streamingByThread[threadId] || chat.modeTransitioningByThread?.[threadId],
  );
  if (busy) {
    useQueuedMessageStore.getState().enqueue(threadId, options);
    return "queued";
  }
  void chat.sendMessage(withPluginBindings(options));
  return "sent";
}
