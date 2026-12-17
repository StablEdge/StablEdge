/**
 * 能力中心 › MCP 的纯函数：分组、注解解析、错误码与工具名解析。不含 React，便于单测。
 */
import type { McpServerSummary } from "../../../generated/commands";
import {
  MCP_NAME_SEPARATOR,
  MCP_TOOL_PREFIX,
  SCOPE_ACCOUNT,
  SCOPE_GROUP_ORDER,
  TOOL_ANNOTATION_HINTS,
} from "./constants";
import {
  KNOWN_ERROR_CODES,
  LOCAL_ABILITY_MODE_BLOCKED,
  LOCAL_MCP_ERROR_PREFIX,
} from "./constantsErrors";

export interface McpServerGroup {
  scope: string;
  servers: McpServerSummary[];
}

/** 按作用域分组（组织提供 / 当前项目 / 我的）；未知作用域归入「我的」。 */
export function groupServers(servers: readonly McpServerSummary[]): McpServerGroup[] {
  const known = new Set<string>(SCOPE_GROUP_ORDER);
  const buckets = new Map<string, McpServerSummary[]>();
  for (const server of servers) {
    const scope = known.has(server.scope) ? server.scope : SCOPE_ACCOUNT;
    buckets.set(scope, [...(buckets.get(scope) ?? []), server]);
  }
  return SCOPE_GROUP_ORDER.filter((scope) => buckets.has(scope)).map((scope) => ({
    scope,
    servers: [...(buckets.get(scope) ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * 工具定义里服务器自报的 MCP 注解（`readOnlyHint` 等）→ 契约名列表，只取值为 true 的。
 * 也接受已换成契约名（`read_only`）的写法。
 */
export function toolAnnotationFlags(annotations: unknown): string[] {
  const record = asRecord(annotations);
  if (!record) return [];
  const flags = new Set<string>();
  for (const [key, value] of Object.entries(record)) {
    if (value !== true) continue;
    const mapped = TOOL_ANNOTATION_HINTS[key] ?? key;
    if (Object.values(TOOL_ANNOTATION_HINTS).includes(mapped)) flags.add(mapped);
  }
  return [...flags];
}

export interface McpToolName {
  server: string;
  tool: string;
}

/** `mcp__<server>__<tool>` → 服务器与工具；不是 MCP 工具名返回 null。 */
export function parseMcpToolName(name: string): McpToolName | null {
  if (!name.startsWith(MCP_TOOL_PREFIX)) return null;
  const rest = name.slice(MCP_TOOL_PREFIX.length);
  const at = rest.indexOf(MCP_NAME_SEPARATOR);
  if (at <= 0 || at + MCP_NAME_SEPARATOR.length >= rest.length) return null;
  return { server: rest.slice(0, at), tool: rest.slice(at + MCP_NAME_SEPARATOR.length) };
}

export function isMcpToolName(name: string): boolean {
  return parseMcpToolName(name) !== null;
}

const ERROR_RE = new RegExp(
  `^\\s*Error:\\s*(${LOCAL_MCP_ERROR_PREFIX}[A-Z_]+|${LOCAL_ABILITY_MODE_BLOCKED})\\s*:?\\s*([\\s\\S]*)$`,
);

export interface McpToolError {
  code: string;
  /** 已登记的错误码（有对应 i18n 说明）；未登记时为 null。 */
  known: string | null;
  detail: string;
}

/** 工具结果 `Error: LOCAL_MCP_X: <说明>` → 错误码与说明；不是 MCP 错误返回 null。 */
export function parseMcpToolError(output: string | undefined): McpToolError | null {
  if (!output) return null;
  const match = ERROR_RE.exec(output);
  if (!match) return null;
  const code = match[1];
  const known = (KNOWN_ERROR_CODES as readonly string[]).includes(code) ? code : null;
  return { code, known, detail: match[2].trim() };
}

/** 两段 JSON 是否不同（用稳定序列化比，键序不同不算变化）。 */
export function jsonDiffers(a: unknown, b: unknown): boolean {
  return stableJson(a) !== stableJson(b);
}

export function stableJson(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2) ?? "";
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  const record = asRecord(value);
  if (!record) return value ?? null;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, sortKeys(record[key])]),
  );
}

export function fieldOf(value: unknown, key: string): unknown {
  return asRecord(value)?.[key];
}
