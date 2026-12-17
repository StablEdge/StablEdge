import type { ConversationRevealRequest } from "./conversationFindStore";

/** 仍待定位的请求；已消费的一次性跳转（通知 / 全局搜索 / 问题卡）视为没有。 */
export function pendingReveal(
  request: ConversationRevealRequest | undefined,
): ConversationRevealRequest | undefined {
  return request && !request.consumed ? request : undefined;
}
