/**
 * 会话 id（总方案 9.2 统一 target `{kind:"conversation", id}` 的 id）：`<来源前缀><来源内 key>`。
 * 宿主把 id 当不透明字符串，只用于分组和回传；前缀只在前端这里解析。
 * 0.4.6 起公告、工单、IM 只需在 CONVERSATION_ID_PREFIX 加一项，不用改宿主。
 */

export const CONVERSATION_ID_PREFIX = {
  /** 同事转发：key 为 share_uuid（采纳 U6）。 */
  COLLEAGUE: "colleague:",
} as const;

export const CONVERSATION_SOURCE = {
  COLLEAGUE: "colleague",
} as const;

export type ConversationSource = (typeof CONVERSATION_SOURCE)[keyof typeof CONVERSATION_SOURCE];

export interface ParsedConversationId {
  source: ConversationSource;
  key: string;
}

const PREFIX_BY_SOURCE: Readonly<Record<ConversationSource, string>> = {
  [CONVERSATION_SOURCE.COLLEAGUE]: CONVERSATION_ID_PREFIX.COLLEAGUE,
};

export function toColleagueConversationId(shareUuid: string): string {
  return `${CONVERSATION_ID_PREFIX.COLLEAGUE}${shareUuid}`;
}

/** 前缀不认识或 key 为空时返回 null。 */
export function parseConversationId(id: string): ParsedConversationId | null {
  for (const source of Object.values(CONVERSATION_SOURCE)) {
    const prefix = PREFIX_BY_SOURCE[source];
    if (!id.startsWith(prefix)) continue;
    const key = id.slice(prefix.length);
    return key ? { source, key } : null;
  }
  return null;
}
