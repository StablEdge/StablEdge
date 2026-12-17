/**
 * thread_key 规则：`<source_kind>:<conversation_id>`。
 * - 按会话定 key（share 用 share / conversation uuid），private 线程不拆 key，聚合通知与会话一一对应；
 * - conversation_id 去首尾空白后不能为空，自身可以含分隔符（只按第一个分隔符切）；
 * - 解析时来源不认识就降级为 unknown，不抛错。
 */
import { INBOX_THREAD_KEY_SEPARATOR } from "./constants";
import { parseSourceKind } from "./sourceKind";
import type { InboxThreadKey, InboxThreadKeyParts, SourceKind } from "./types";

export function buildThreadKey(
  sourceKind: SourceKind,
  conversationId: unknown,
): InboxThreadKey | null {
  if (typeof conversationId !== "string") return null;
  const id = conversationId.trim();
  if (!id) return null;
  return `${sourceKind}${INBOX_THREAD_KEY_SEPARATOR}${id}` as InboxThreadKey;
}

export function parseThreadKey(raw: unknown): InboxThreadKeyParts | null {
  if (typeof raw !== "string") return null;
  const at = raw.indexOf(INBOX_THREAD_KEY_SEPARATOR);
  if (at <= 0) return null;
  const conversationId = raw.slice(at + INBOX_THREAD_KEY_SEPARATOR.length).trim();
  if (!conversationId) return null;
  return { source_kind: parseSourceKind(raw.slice(0, at)), conversation_id: conversationId };
}

export function isInboxThreadKey(raw: unknown): raw is InboxThreadKey {
  const parts = parseThreadKey(raw);
  return parts !== null && buildThreadKey(parts.source_kind, parts.conversation_id) === raw;
}
