/**
 * `chat_outbox_*` 宿主命令（Q-286-3）的调用与行转换。四条命令都带调用方捕获的账号作用域
 * token：一次发送从 put 到 delete / mark_failed 用同一个 token，中途换号时宿主拒写，
 * 不会写进另一个账号的库。
 */
import {
  chipHintsFromUnknown,
  compactChipHints,
} from "../../../components/Chat/chatInput/chipHints";
import type { AccountScopeToken } from "../../../platform/accountScope";
import { CMD, type ContractResult } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import type { QueuedSendOptions } from "../../../stores/queuedMessageStore";
import { OUTBOX_STATUS } from "./constants";
import type { OutboxItem } from "./outboxStore";

type ChatOutboxEntry = ContractResult<typeof CMD.CHAT_OUTBOX_LIST>[number];

function parseOptions(raw: string): QueuedSendOptions | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const options = parsed as QueuedSendOptions;
    return typeof options.content === "string" ? options : null;
  } catch {
    return null;
  }
}

function parseHints(raw: string | null): OutboxItem["hints"] {
  if (!raw) return undefined;
  try {
    return compactChipHints(chipHintsFromUnknown(JSON.parse(raw)));
  } catch {
    return undefined;
  }
}

/** 宿主行 → 内存条目；发送参数损坏的行返回 null（调用方删掉它）。 */
export function outboxItemFromEntry(entry: ChatOutboxEntry): OutboxItem | null {
  const options = parseOptions(entry.options_json);
  if (!options) return null;
  const hints = parseHints(entry.hints_json);
  return {
    id: entry.id,
    threadId: entry.thread_id,
    options,
    draftText: entry.draft_text,
    ...(hints ? { hints } : {}),
    status: entry.status === OUTBOX_STATUS.FAILED ? OUTBOX_STATUS.FAILED : OUTBOX_STATUS.PENDING,
    ...(entry.last_error_code ? { errorCode: entry.last_error_code } : {}),
    createdAtMs: entry.created_at_ms,
  };
}

export async function putOutboxEntry(
  item: OutboxItem,
  scopeToken: AccountScopeToken,
): Promise<void> {
  const hints = compactChipHints(item.hints);
  await invokeCmd(CMD.CHAT_OUTBOX_PUT, {
    entry: {
      id: item.id,
      thread_id: item.threadId,
      options_json: JSON.stringify(item.options),
      draft_text: item.draftText,
      hints_json: hints ? JSON.stringify(hints) : null,
      quoted_text: null,
    },
    scopeToken,
  });
}

export async function listOutboxEntries(
  threadId: string,
  scopeToken: AccountScopeToken,
): Promise<{ items: OutboxItem[]; brokenIds: string[] }> {
  const entries = await invokeCmd(CMD.CHAT_OUTBOX_LIST, { threadId, scopeToken });
  const items: OutboxItem[] = [];
  const brokenIds: string[] = [];
  for (const entry of entries) {
    const item = outboxItemFromEntry(entry);
    if (item) items.push(item);
    else brokenIds.push(entry.id);
  }
  return { items, brokenIds };
}

export async function markOutboxEntryFailed(
  id: string,
  errorCode: string,
  scopeToken: AccountScopeToken,
): Promise<void> {
  await invokeCmd(CMD.CHAT_OUTBOX_MARK_FAILED, { id, errorCode, scopeToken });
}

export async function deleteOutboxEntry(id: string, scopeToken: AccountScopeToken): Promise<void> {
  await invokeCmd(CMD.CHAT_OUTBOX_DELETE, { id, scopeToken });
}

/** outbox 只是兜底：写宿主失败只记日志，不打断发送、不弹提示。 */
export function warnOutboxFailure(op: string, id: string, error: unknown): void {
  logger.warn(`[outbox] ${op} 失败 id=${id}`, error);
}
