/**
 * 从 memory 工具的入参与结果判断落到哪一档（范围 × 种类）。
 *
 * 结果里的条目由宿主回填，比入参可靠（入参可能缺省种类、update / forget 不带范围），
 * 所以先看结果、再退回入参；两边都没有时返回 null，卡片退回通用文案。
 */
import { MEMORY_KIND, MEMORY_SCOPE, type MemoryKind } from "../../../generated/memoryProtocol";
import { MEMORY_FORGOTTEN, MEMORY_SAVED_PREFIX } from "../tool-output/constants";
import { asRecord, nonEmptyString, parseJsonOutput } from "../tool-output/toolOutputJson";
import {
  LEGACY_MEMORY_READ_TOOLS,
  LEGACY_MEMORY_WRITE_TOOLS,
  MEMORY_ACTION_APPEND,
  MEMORY_ACTION_FORGET,
  MEMORY_ACTION_GET,
  MEMORY_ACTION_SEARCH,
  MEMORY_ACTION_UPDATE,
  MEMORY_CARD_ELLIPSIS,
  MEMORY_CARD_NAME_MAX_CHARS,
  MEMORY_FIELD_ACTION,
  MEMORY_FIELD_KIND,
  MEMORY_FIELD_MEMORY_ID,
  MEMORY_FIELD_NOTE,
  MEMORY_FIELD_QUERY,
  MEMORY_FIELD_SCOPE,
  MEMORY_FIELD_TEXT,
  MEMORY_FIELD_TITLE,
  MEMORY_READ_ACTIONS,
  MEMORY_SCOPE_LABEL_KEYS,
  MEMORY_SCOPE_THREAD,
  MEMORY_TIER_LABEL_KEYS,
  MEMORY_TOOL,
  THREAD_MEMORY_ID_PREFIX,
  type MemoryCardScope,
  type MemoryWriteAction,
} from "./constants";

export interface MemoryTier {
  scope: MemoryCardScope;
  /** 读取整个范围时没有种类；本对话记忆不分种类，恒为 null。 */
  kind: MemoryKind | null;
}

const RECEIPT_PREFIXES: readonly string[] = [MEMORY_SAVED_PREFIX, MEMORY_FORGOTTEN];
const JSON_OBJECT_OPENER = "{";
const SCOPES: ReadonlySet<string> = new Set([...Object.values(MEMORY_SCOPE), MEMORY_SCOPE_THREAD]);
const KINDS: ReadonlySet<string> = new Set(Object.values(MEMORY_KIND));
const WRITE_ACTIONS: ReadonlySet<string> = new Set([
  MEMORY_ACTION_APPEND,
  MEMORY_ACTION_UPDATE,
  MEMORY_ACTION_FORGET,
]);

export function parseMemoryArgs(input: string): Record<string, unknown> | null {
  return asRecord(parseJsonOutput(input));
}

/** 统一工具与旧细粒度工具名都折算成 action；不是 memory 工具返回空串。 */
export function memoryAction(toolName: string, input: string): string {
  const legacy = LEGACY_MEMORY_WRITE_TOOLS[toolName] ?? LEGACY_MEMORY_READ_TOOLS[toolName];
  if (legacy) return legacy;
  if (toolName !== MEMORY_TOOL) return "";
  return nonEmptyString(parseMemoryArgs(input)?.[MEMORY_FIELD_ACTION]);
}

export function memoryWriteAction(toolName: string, input: string): MemoryWriteAction | null {
  const action = memoryAction(toolName, input);
  return WRITE_ACTIONS.has(action) ? (action as MemoryWriteAction) : null;
}

export function isMemoryReadCall(toolName: string, input: string): boolean {
  return MEMORY_READ_ACTIONS.has(memoryAction(toolName, input));
}

/** 结果里的条目：保存 / 删除回执是「固定句 + 条目 JSON」，更新与查看直接是条目 JSON。 */
export function memoryResultEntry(output: string | undefined): Record<string, unknown> | null {
  const text = output?.trim() ?? "";
  if (RECEIPT_PREFIXES.some((prefix) => text.startsWith(prefix))) {
    const start = text.indexOf(JSON_OBJECT_OPENER);
    return start < 0 ? null : asRecord(parseJsonOutput(text.slice(start)));
  }
  return asRecord(parseJsonOutput(text));
}

function asScope(value: unknown): MemoryCardScope | null {
  return typeof value === "string" && SCOPES.has(value) ? (value as MemoryCardScope) : null;
}

function asKind(value: unknown): MemoryKind | null {
  return typeof value === "string" && KINDS.has(value) ? (value as MemoryKind) : null;
}

export function resolveMemoryTier(input: string, output?: string): MemoryTier | null {
  const entry = memoryResultEntry(output);
  const args = parseMemoryArgs(input);
  const scope =
    asScope(entry?.[MEMORY_FIELD_SCOPE]) ??
    asScope(args?.[MEMORY_FIELD_SCOPE]) ??
    (nonEmptyString(args?.[MEMORY_FIELD_MEMORY_ID]).startsWith(THREAD_MEMORY_ID_PREFIX)
      ? MEMORY_SCOPE_THREAD
      : null);
  if (!scope) return null;
  // 本对话记忆不分种类：模型传了 kind 也被忽略，卡片不跟着显示。
  if (scope === MEMORY_SCOPE_THREAD) return { scope, kind: null };
  const kind = asKind(entry?.[MEMORY_FIELD_KIND]) ?? asKind(args?.[MEMORY_FIELD_KIND]);
  return { scope, kind };
}

export function memoryTierLabelKey(tier: MemoryTier): string {
  return tier.kind && tier.scope !== MEMORY_SCOPE_THREAD
    ? MEMORY_TIER_LABEL_KEYS[tier.scope][tier.kind]
    : MEMORY_SCOPE_LABEL_KEYS[tier.scope];
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  return flat.length > MEMORY_CARD_NAME_MAX_CHARS
    ? `${flat.slice(0, MEMORY_CARD_NAME_MAX_CHARS)}${MEMORY_CARD_ELLIPSIS}`
    : flat;
}

/** 记忆的可读名：标题优先，没有标题取正文开头；结果里的条目优先于入参。 */
export function memoryDisplayName(input: string, output?: string): string {
  for (const record of [memoryResultEntry(output), parseMemoryArgs(input)]) {
    if (!record) continue;
    const name =
      nonEmptyString(record[MEMORY_FIELD_TITLE]) ||
      nonEmptyString(record[MEMORY_FIELD_TEXT]) ||
      nonEmptyString(record[MEMORY_FIELD_NOTE]);
    if (name) return clip(name);
  }
  return "";
}

/** 读取类紧凑行的说明：搜索显示检索词，查看显示条目名，读取整个范围不需要说明（档位徽标已表达）。 */
export function memoryReadDetail(toolName: string, input: string, output?: string): string {
  const action = memoryAction(toolName, input);
  if (action === MEMORY_ACTION_SEARCH) {
    return nonEmptyString(parseMemoryArgs(input)?.[MEMORY_FIELD_QUERY]);
  }
  return action === MEMORY_ACTION_GET ? memoryDisplayName("", output) : "";
}

/** 写入卡片展开后给用户看的正文（append / update 的 text，旧会话里叫 note）。 */
export function memoryWrittenText(input: string): string {
  const args = parseMemoryArgs(input);
  return nonEmptyString(args?.[MEMORY_FIELD_TEXT]) || nonEmptyString(args?.[MEMORY_FIELD_NOTE]);
}
