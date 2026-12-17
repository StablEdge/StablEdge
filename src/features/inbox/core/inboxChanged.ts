/**
 * 宿主事件 `inbox:changed` 的 payload 守卫。宿主（H1）尚未实现，按 unknown 缩窄：
 * - 不是对象、thread_key 不合规（见 threadKey.ts）→ null，监听方直接忽略；
 * - source_kind 不认识 → 降级为 unknown，不丢事件（监听方可整体刷新）。
 */
import { isSourceKind, parseSourceKind } from "./sourceKind";
import { isInboxThreadKey, parseThreadKey } from "./threadKey";
import type { InboxChangedPayload, InboxThreadKey } from "./types";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseInboxChangedPayload(raw: unknown): InboxChangedPayload | null {
  const record = asRecord(raw);
  if (!record) return null;
  const threadKey = record.thread_key;
  if (typeof threadKey !== "string" || !parseThreadKey(threadKey)) return null;
  return {
    source_kind: parseSourceKind(record.source_kind),
    thread_key: threadKey as InboxThreadKey,
  };
}

/** 严格守卫：source_kind 必须是已知枚举（含 unknown）、thread_key 必须是规范形式。 */
export function isInboxChangedPayload(raw: unknown): raw is InboxChangedPayload {
  const record = asRecord(raw);
  return record !== null && isSourceKind(record.source_kind) && isInboxThreadKey(record.thread_key);
}
