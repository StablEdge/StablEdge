import { getAppVersionInfo } from "../../../../api/appInfo";
import type { ThreadInfo } from "../../../../generated/commands";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import type { ChatState } from "../../../../stores/chatState";

/**
 * 对话数据导出：把某个对话在持久层与前端内存里的原样数据写成一份 JSON，供排障分析。
 *
 * 只读纪律：持久层只经 `thread_list` / `thread_messages_load` 两个读命令取数，
 * 不调用任何会写 user.db 的命令；落盘只写用户在另存为对话框里选定的文件。
 *
 * 同时导出内存快照，是因为很多 UI 判定（如手动压缩是否可用）读的是 store 里
 * 已水合 / 分页投影的段，而不是磁盘真源；两份对照才能看出差异。
 */
export const CONVERSATION_EXPORT_FORMAT = "stabledge.conversation-export";
export const CONVERSATION_EXPORT_VERSION = 1;
export const CONVERSATION_EXPORT_EXTENSION = "json";
const JSON_INDENT = 2;

/**
 * `JSON.stringify` 会吞掉 `undefined` 字段、把 `NaN` / `Infinity` 写成 `null`——
 * 而这些恰恰是排查 seqNo 等字段异常时要看的值，所以显式标记出来。
 */
export const NON_JSON_MARKER = {
  undefined: "[undefined]",
  nan: "[NaN]",
  infinity: "[Infinity]",
  negativeInfinity: "[-Infinity]",
} as const;

export interface PersistedSnapshot {
  /** 解析成功时的段数组；解析失败为 `null`，此时看 `raw`。 */
  segments: unknown[] | null;
  /** 仅在解析失败时保留原文，避免正常情况下内容重复一份。 */
  raw: string | null;
  parseError: string | null;
}

export interface StoreSnapshot {
  isActiveThread: boolean;
  isStreaming: boolean;
  /** `null` 表示内存里没有这个对话的段（未打开或已释放）。 */
  segments: unknown[] | null;
  renderPage: unknown;
  hydratedRevision: number | null;
  messageLoadStatus: string | null;
  contextUsage: unknown;
}

export interface ConversationExport {
  format: typeof CONVERSATION_EXPORT_FORMAT;
  version: typeof CONVERSATION_EXPORT_VERSION;
  exportedAt: string;
  app: { version: string; platform: string } | null;
  thread: ThreadInfo;
  persisted: PersistedSnapshot;
  store: StoreSnapshot;
}

export function parsePersistedSegments(raw: string): PersistedSnapshot {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return { segments: parsed, raw: null, parseError: null };
    return { segments: null, raw, parseError: "not an array" };
  } catch (error) {
    return { segments: null, raw, parseError: String(error) };
  }
}

export function snapshotStore(state: ChatState, threadId: string): StoreSnapshot {
  return {
    isActiveThread: state.activeThreadId === threadId,
    isStreaming: threadId in state.streamingByThread,
    segments: state.segmentsByThread[threadId] ?? null,
    renderPage: state.renderPagesByThread[threadId] ?? null,
    hydratedRevision: state.hydratedRevisionByThread[threadId] ?? null,
    messageLoadStatus: state.messageLoadStatusByThread[threadId] ?? null,
    contextUsage: state.contextUsageByThread[threadId] ?? null,
  };
}

function markNonJsonValues(_key: string, value: unknown): unknown {
  if (value === undefined) return NON_JSON_MARKER.undefined;
  if (typeof value !== "number" || Number.isFinite(value)) return value;
  if (Number.isNaN(value)) return NON_JSON_MARKER.nan;
  return value > 0 ? NON_JSON_MARKER.infinity : NON_JSON_MARKER.negativeInfinity;
}

export function serializeConversationExport(payload: ConversationExport): string {
  return JSON.stringify(payload, markNonJsonValues, JSON_INDENT);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `stabledge-conversation-<id>-<yyyyMMdd-HHmmss>.json`；id 中的非安全字符替换为 `_`。 */
export function conversationExportFileName(threadId: string, now: Date): string {
  const safeId = threadId.replace(/[^A-Za-z0-9_-]/g, "_");
  const date = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `stabledge-conversation-${safeId}-${date}-${time}.${CONVERSATION_EXPORT_EXTENSION}`;
}

export async function buildConversationExport(
  thread: ThreadInfo,
  state: ChatState,
  now: Date,
): Promise<ConversationExport> {
  const [raw, version] = await Promise.all([
    invokeCmd(CMD.THREAD_MESSAGES_LOAD, { threadId: thread.id }),
    getAppVersionInfo().catch(() => null),
  ]);
  return {
    format: CONVERSATION_EXPORT_FORMAT,
    version: CONVERSATION_EXPORT_VERSION,
    exportedAt: now.toISOString(),
    app: version ? { version: version.version, platform: version.platform } : null,
    thread,
    persisted: parsePersistedSegments(raw),
    store: snapshotStore(state, thread.id),
  };
}
