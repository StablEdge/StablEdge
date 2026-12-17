/**
 * send 卡复核通过后发出宿主交回的正文（用户 11-18 17:5x 定）：当作用户自己发的普通消息，
 * 档位、模型、思考开关都按这个对话（草稿按草稿）当前的选择，和在输入框里按回车一样；
 * 用户段 metadata 记 `starterOrigin`，气泡上方标「来自插件「X」」。不走插件发起通路。
 */
import type { PluginStarterCard } from "../../../generated/commands";
import { DEFAULT_CHAT_MODE, DRAFT_THREAD_MODE_KEY } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../../stores/modelStore";
import { resolveThreadEffort } from "../../../stores/threadEffort";
import { withPluginBindings } from "../../plugin-workspace/agentBindings";

export function sendStarterPrompt(
  threadId: string | null,
  prompt: string,
  card: PluginStarterCard,
): void {
  const chat = useChatStore.getState();
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, threadId);
  chat.sendMessage(
    withPluginBindings({
      threadId,
      content: prompt,
      modelKey,
      chatMode: chat.modeByThread[threadId ?? DRAFT_THREAD_MODE_KEY] ?? DEFAULT_CHAT_MODE,
      enableThinking: resolveThreadThinking(models, threadId),
      reasoningEffort: resolveThreadEffort(models, threadId, modelKey) ?? undefined,
      starterOrigin: { pluginId: card.pluginId, pluginName: card.pluginName, cardId: card.cardId },
    }),
  );
}
