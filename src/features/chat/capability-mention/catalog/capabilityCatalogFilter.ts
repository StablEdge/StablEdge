/**
 * 「/」菜单的过滤与排序（纯函数）。
 *
 * - 过滤词可带种类前缀：`mcp:git` 只看 MCP 服务，`plugin:` / `tool:` / `cli:` 同理；
 * - 三级匹配：名字（target）→ 显示名 → 描述，都不含则不列；
 * - 排序：可用的在前，同为可用 / 不可用时按匹配级别，再按原顺序（稳定）。
 */
import type { CapabilityKind } from "../../../../entities/chat";
import type { CapabilityItem } from "./capabilitySources";
import { CAPABILITY_KEY_SEPARATOR, CAPABILITY_QUERY_KIND_PREFIX } from "../ref/constants";

export interface CapabilityQuery {
  /** 去掉种类前缀、转小写、去首尾空白后的过滤词。 */
  text: string;
  kind: CapabilityKind | null;
}

const MATCH_TARGET = 0;
const MATCH_TITLE = 1;
const MATCH_DESCRIPTION = 2;
const NO_MATCH = -1;

export function parseCapabilityQuery(raw: string): CapabilityQuery {
  const trimmed = raw.trim();
  const sep = trimmed.indexOf(CAPABILITY_KEY_SEPARATOR);
  if (sep > 0) {
    const kind = CAPABILITY_QUERY_KIND_PREFIX[trimmed.slice(0, sep).toLowerCase()];
    const rest = trimmed.slice(sep + 1).trim();
    if (kind) return { text: rest.toLowerCase(), kind };
  }
  return { text: trimmed.toLowerCase(), kind: null };
}

function matchLevel(entry: CapabilityItem, text: string): number {
  if (!text) return MATCH_TARGET;
  if (entry.ref.target.toLowerCase().includes(text)) return MATCH_TARGET;
  if (entry.ref.title.toLowerCase().includes(text)) return MATCH_TITLE;
  if (entry.description.toLowerCase().includes(text)) return MATCH_DESCRIPTION;
  return NO_MATCH;
}

export function filterCapabilityItems(
  items: readonly CapabilityItem[],
  query: CapabilityQuery,
): CapabilityItem[] {
  return items
    .map((entry, index) => ({ entry, index, level: matchLevel(entry, query.text) }))
    .filter(
      ({ entry, level }) => level !== NO_MATCH && (!query.kind || entry.ref.kind === query.kind),
    )
    .sort(
      (a, b) =>
        Number(a.entry.reason !== null) - Number(b.entry.reason !== null) ||
        a.level - b.level ||
        a.index - b.index,
    )
    .map(({ entry }) => entry);
}
