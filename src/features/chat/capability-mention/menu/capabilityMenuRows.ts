/**
 * 「/」菜单的行模型（纯函数，UIUX 稿第 1 节）：
 *
 * - 组固定顺序 功力包 → 技能 → 插件 → MCP → CLI（功力包按宿主清单顺序，置顶在宿主里排好；
 *   一个包都没有时「全部」tab 里整组不出现）；「全部」tab 且没有过滤词时每组只预览前
 *   {@link CAPABILITY_MENU_GROUP_PREVIEW} 个，余下折成一行「其余 N 个」（点了进该分类）；
 * - 打分：名字前缀 4 > 名字 / 别名包含 3 > 只有描述命中 1；MCP 工具也参与，命中的工具挂在
 *   服务器下面（分数按工具最高分减半档），服务器不可用时不展开；
 * - 组内排序：可用在前（本对话没打开的工作区插件排在可用条目之后、不可用的之前，稿 ⑥）→
 *   有过滤词时按分数 → 置顶在前，其余保持来源顺序；
 * - 当前档位不给本地能力时，MCP / CLI 整组换成一行模式提示；
 * - 空组：「全部」tab 里是一行提示，单个分类里是大空状态；全都没装是 allEmpty，过滤无果是 nomatch。
 * - 过滤词以 `pack:` / `skill:` / `plugin:` / `mcp:` / `cli:` 开头时直接切到对应 tab。
 */
import type { CapabilityRef } from "../../../../entities/chat";
import { needsWorkspaceOpen } from "../catalog/capabilityPluginSources";
import { capabilityKey } from "../ref/capabilityRef";
import type { CapabilityItem } from "../catalog/capabilitySources";
import { CAPABILITY_KIND } from "../ref/constants";

export type CapabilityMenuKind = "pack" | "skill" | "plugin" | "mcp" | "cli";
export type CapabilityMenuTab = "all" | CapabilityMenuKind;

export const CAPABILITY_MENU_KINDS: readonly CapabilityMenuKind[] = [
  "pack",
  "skill",
  "plugin",
  "mcp",
  "cli",
];
/** 「全部」tab 不带过滤词时每组预览的条数。 */
export const CAPABILITY_MENU_GROUP_PREVIEW = 4;
/** 插件自带技能在技能清单里的名字前缀：插件已单列一组，技能组里不再重复。 */
const PLUGIN_SKILL_PREFIX = "plugin.";
const LOCAL_MENU_KINDS: ReadonlySet<CapabilityMenuKind> = new Set(["mcp", "cli"]);
const QUERY_PREFIX_RE = /^(pack|skill|plugin|mcp|cli):(.*)$/i;
/** 功力包条目的置顶键前缀（不进置顶偏好，只为在列表里唯一）。 */
const PACK_PIN_KEY_PREFIX = "pack:";

const SCORE_PREFIX = 4;
const SCORE_NAME = 3;
const SCORE_DESCRIPTION = 1;
/** 只靠工具命中的服务器比工具本身低半档。 */
const TOOL_HIT_PENALTY = 0.5;

const MENU_KIND_OF: Record<CapabilityRef["kind"], CapabilityMenuKind> = {
  plugin: "plugin",
  mcp_server: "mcp",
  mcp_tool: "mcp",
  cli: "cli",
};

export interface CapabilityMenuSkill {
  name: string;
  description: string;
}

/** 功力包条目：身份 + 成员数（行尾显示）。 */
export interface CapabilityMenuPack {
  id: string;
  name: string;
  description: string;
  memberCount: number;
}

/** 菜单里的一个条目。`item` 为 null 且没有 `pack` 表示技能。 */
export interface CapabilityMenuEntry {
  kind: CapabilityMenuKind;
  /** 置顶键：技能是技能名（沿用旧偏好），功力包是 `pack:<id>`，其余是 `kind:target`。 */
  pinKey: string;
  name: string;
  description: string;
  item: CapabilityItem | null;
  /** 功力包条目才有；它的置顶在能力中心里改，行上不显示置顶按钮。 */
  pack?: CapabilityMenuPack;
}

export type CapabilityMenuRow =
  | { type: "header"; kind: CapabilityMenuKind; count: number }
  | { type: "mode"; kind: CapabilityMenuKind }
  | { type: "emptyInline"; kind: CapabilityMenuKind }
  | { type: "emptyBig"; kind: CapabilityMenuKind }
  | { type: "nomatch" }
  | { type: "allEmpty" }
  | { type: "item"; entry: CapabilityMenuEntry; expanded: boolean }
  | { type: "tool"; entry: CapabilityMenuEntry; server: CapabilityMenuEntry }
  | { type: "more"; kind: CapabilityMenuKind; count: number };

export type CapabilityMenuSelectableRow = Extract<
  CapabilityMenuRow,
  { type: "item" | "tool" | "more" }
>;

export interface CapabilityMenuInput {
  /** 功力包（宿主清单顺序）；不传等于没有。 */
  packs?: readonly CapabilityMenuPack[];
  skills: readonly CapabilityMenuSkill[];
  /** 插件 / MCP 服务 / CLI 条目（已叠加模式拦截，不含工具）。 */
  items: readonly CapabilityItem[];
  /** 已加载的工具（按服务器 id）。 */
  toolsByServer: Readonly<Record<string, readonly CapabilityItem[]>>;
  query: string;
  tab: CapabilityMenuTab;
  expanded: ReadonlySet<string>;
  pinned: ReadonlySet<string>;
  localAllowed: boolean;
}

/** `mcp:git` → `{ tab: "mcp", text: "git" }`；没有分类前缀时 tab 为 null。 */
export function parseCapabilityMenuQuery(raw: string): {
  tab: CapabilityMenuKind | null;
  text: string;
} {
  const match = raw.match(QUERY_PREFIX_RE);
  if (!match) return { tab: null, text: raw };
  return { tab: match[1].toLowerCase() as CapabilityMenuKind, text: match[2] };
}

export function scoreCapabilityMenuText(
  name: string,
  alt: string,
  description: string,
  query: string,
): number {
  if (!query) return SCORE_DESCRIPTION;
  const q = query.toLowerCase();
  const lowerName = name.toLowerCase();
  if (lowerName.startsWith(q)) return SCORE_PREFIX;
  if (lowerName.includes(q) || alt.toLowerCase().includes(q)) return SCORE_NAME;
  return description.toLowerCase().includes(q) ? SCORE_DESCRIPTION : 0;
}

export function capabilityMenuEntry(item: CapabilityItem): CapabilityMenuEntry {
  return {
    kind: MENU_KIND_OF[item.ref.kind],
    pinKey: capabilityKey(item.ref),
    name: item.ref.title,
    description: item.description,
    item,
  };
}

function skillEntries(skills: readonly CapabilityMenuSkill[]): CapabilityMenuEntry[] {
  return skills
    .filter((skill) => !skill.name.startsWith(PLUGIN_SKILL_PREFIX))
    .map((skill) => ({
      kind: "skill",
      pinKey: skill.name,
      name: skill.name,
      description: skill.description,
      item: null,
    }));
}

function packEntries(packs: readonly CapabilityMenuPack[] | undefined): CapabilityMenuEntry[] {
  return (packs ?? []).map((pack) => ({
    kind: "pack",
    pinKey: `${PACK_PIN_KEY_PREFIX}${pack.id}`,
    name: pack.name,
    description: pack.description,
    item: null,
    pack,
  }));
}

export function isCapabilityMenuEntryUsable(entry: CapabilityMenuEntry): boolean {
  return entry.item?.reason == null;
}

/** 组内档位：可直接插入 2 > 要先打开工作区 1 > 不可用 0。 */
function entryRank(entry: CapabilityMenuEntry): number {
  if (!isCapabilityMenuEntryUsable(entry)) return 0;
  return entry.item && needsWorkspaceOpen(entry.item) ? 1 : 2;
}

interface Scored {
  entry: CapabilityMenuEntry;
  score: number;
  index: number;
  tools: CapabilityMenuEntry[] | null;
}

function entriesOf(kind: CapabilityMenuKind, input: CapabilityMenuInput): CapabilityMenuEntry[] {
  if (kind === "pack") return packEntries(input.packs);
  if (kind === "skill") return skillEntries(input.skills);
  return input.items.map(capabilityMenuEntry).filter((entry) => entry.kind === kind);
}

/** 某一组过滤、打分、排序后的条目（带命中的工具）。 */
export function capabilityMenuGroup(
  kind: CapabilityMenuKind,
  input: CapabilityMenuInput,
  query: string,
): Scored[] {
  const out: Scored[] = [];
  entriesOf(kind, input).forEach((entry, index) => {
    const alt = entry.item?.ref.kind === CAPABILITY_KIND.PLUGIN ? entry.item.ref.target : "";
    let score = scoreCapabilityMenuText(entry.name, alt, entry.description, query);
    let tools: CapabilityMenuEntry[] | null = null;
    const serverId = entry.item?.serverId;
    if (kind === "mcp" && query && serverId && isCapabilityMenuEntryUsable(entry)) {
      const hits = (input.toolsByServer[serverId] ?? [])
        .map((tool) => ({
          tool,
          score: scoreCapabilityMenuText(tool.ref.title, tool.ref.target, tool.description, query),
        }))
        .filter((hit) => hit.score > 0);
      if (hits.length > 0) {
        tools = hits.map((hit) => capabilityMenuEntry(hit.tool));
        score = Math.max(score, Math.max(...hits.map((hit) => hit.score)) - TOOL_HIT_PENALTY);
      }
    }
    if (score > 0) out.push({ entry, score, index, tools });
  });
  const rank = (x: Scored) => entryRank(x.entry);
  const pin = (x: Scored) => Number(input.pinned.has(x.entry.pinKey));
  return out.sort(
    (a, b) =>
      rank(b) - rank(a) || (query ? b.score - a.score : 0) || pin(b) - pin(a) || a.index - b.index,
  );
}

function pushGroup(
  rows: CapabilityMenuRow[],
  kind: CapabilityMenuKind,
  input: CapabilityMenuInput,
  query: string,
) {
  const all = input.tab === "all";
  const group = capabilityMenuGroup(kind, input, query);
  if (!input.localAllowed && LOCAL_MENU_KINDS.has(kind)) {
    if (query && group.length === 0) return;
    if (all) rows.push({ type: "header", kind, count: group.length });
    rows.push({ type: "mode", kind });
    return;
  }
  if (group.length === 0) {
    // 没建过功力包的人在「全部」里不必先看一行空提示；单独的功力包 tab 照常给大空状态。
    if (query || (all && kind === "pack")) return;
    if (all) rows.push({ type: "header", kind, count: 0 }, { type: "emptyInline", kind });
    else rows.push({ type: "emptyBig", kind });
    return;
  }
  if (all) rows.push({ type: "header", kind, count: group.length });
  const limit = all && !query ? CAPABILITY_MENU_GROUP_PREVIEW : group.length;
  for (const scored of group.slice(0, limit)) {
    const serverId = scored.entry.item?.serverId;
    const expanded = kind === "mcp" && !!serverId && input.expanded.has(serverId);
    rows.push({ type: "item", entry: scored.entry, expanded });
    if (kind !== "mcp" || !serverId || !isCapabilityMenuEntryUsable(scored.entry)) continue;
    const tools =
      scored.tools ??
      (expanded ? (input.toolsByServer[serverId] ?? []).map(capabilityMenuEntry) : []);
    for (const tool of tools) rows.push({ type: "tool", entry: tool, server: scored.entry });
  }
  if (group.length > limit) rows.push({ type: "more", kind, count: group.length - limit });
}

/** 组装菜单行。`query` 是去掉分类前缀后的过滤词。 */
export function buildCapabilityMenuRows(input: CapabilityMenuInput): CapabilityMenuRow[] {
  const query = input.query.trim();
  const nothingInstalled =
    input.items.length === 0 &&
    skillEntries(input.skills).length === 0 &&
    packEntries(input.packs).length === 0;
  if (!query && nothingInstalled) return [{ type: "allEmpty" }];
  const rows: CapabilityMenuRow[] = [];
  const kinds = input.tab === "all" ? CAPABILITY_MENU_KINDS : [input.tab];
  for (const kind of kinds) pushGroup(rows, kind, input, query);
  return rows.length > 0 ? rows : [{ type: "nomatch" }];
}

/** 各 tab 的条数（过滤后）。 */
export function capabilityMenuCounts(
  input: CapabilityMenuInput,
): Record<CapabilityMenuTab, number> {
  const query = input.query.trim();
  const counts = { all: 0, pack: 0, skill: 0, plugin: 0, mcp: 0, cli: 0 };
  for (const kind of CAPABILITY_MENU_KINDS) {
    counts[kind] = capabilityMenuGroup(kind, input, query).length;
    counts.all += counts[kind];
  }
  return counts;
}

export function isSelectableMenuRow(row: CapabilityMenuRow): row is CapabilityMenuSelectableRow {
  return row.type === "item" || row.type === "tool" || row.type === "more";
}
