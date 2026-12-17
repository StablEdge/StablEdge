import { PEER_RESERVED_SENDER_LABEL_KEY } from "./constants";

/** 保留发件方的显示名 i18n key；普通对话 id 返回 `null`。 */
export function reservedSenderLabelKey(threadId: string | null | undefined): string | null {
  if (!threadId) return null;
  return Object.hasOwn(PEER_RESERVED_SENDER_LABEL_KEY, threadId)
    ? PEER_RESERVED_SENDER_LABEL_KEY[threadId]
    : null;
}

/** 是否宿主保留的发件方（不是可打开的对话）。 */
export function isReservedSender(threadId: string | null | undefined): boolean {
  return reservedSenderLabelKey(threadId) !== null;
}
