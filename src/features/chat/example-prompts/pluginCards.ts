/**
 * 插件卡候选（方案 §4.3），纯函数。
 *
 * 宿主已排好顺序：插件之间按最近使用→安装时间→plugin_id，同一插件内动态在前→priority，
 * 每个插件最多 3 张。这里只做宿主不管的：
 * 1. 排除总开关关了、这个插件被单独关了、卡被藏了、动态卡已过期的，其余保持宿主顺序；
 * 2. 轮流取（第一轮每个插件各一张……）在 exampleSlots 里按卡位上限做。
 */
import type { PluginStarterCard } from "../../../generated/commands";

export interface PluginCandidate {
  /** `plugin:<pluginId>:<cardId>`，藏卡、FLIP 补位都按它。 */
  id: string;
  pluginId: string;
  card: PluginStarterCard;
}

export interface PluginCandidateInput {
  cards: readonly PluginStarterCard[];
  /** `examples.plugins` 总开关。 */
  enabled: boolean;
  /** 单独关掉的插件。 */
  pluginsOff: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
  now: number;
}

const PLUGIN_CARD_ID_PREFIX = "plugin:";

export function pluginCardId(pluginId: string, cardId: string): string {
  return `${PLUGIN_CARD_ID_PREFIX}${pluginId}:${cardId}`;
}

export function pluginCandidatesOf(input: PluginCandidateInput): PluginCandidate[] {
  if (!input.enabled) return [];
  return input.cards
    .filter(
      (card) =>
        !input.pluginsOff.has(card.pluginId) &&
        !input.hidden.has(pluginCardId(card.pluginId, card.cardId)) &&
        (card.expiresAt === null || card.expiresAt > input.now),
    )
    .map((card) => ({
      id: pluginCardId(card.pluginId, card.cardId),
      pluginId: card.pluginId,
      card,
    }));
}

/**
 * 轮流取：第一轮每个插件各出一张，第二轮再各补一张……单个插件最多 `perPlugin` 张，合计最多 `total` 张。
 * 结果按取到的先后排（第一轮的在前）。
 */
export function roundRobinPlugins<T extends { pluginId: string }>(
  candidates: readonly T[],
  total: number,
  perPlugin: number,
): T[] {
  const groups: T[][] = [];
  const index = new Map<string, number>();
  for (const candidate of candidates) {
    const at = index.get(candidate.pluginId);
    if (at === undefined) {
      index.set(candidate.pluginId, groups.length);
      groups.push([candidate]);
    } else {
      groups[at]?.push(candidate);
    }
  }
  const picked: T[] = [];
  for (let round = 0; round < perPlugin && picked.length < total; round += 1) {
    for (const group of groups) {
      const candidate = group[round];
      if (!candidate) continue;
      picked.push(candidate);
      if (picked.length >= total) break;
    }
  }
  return picked;
}
