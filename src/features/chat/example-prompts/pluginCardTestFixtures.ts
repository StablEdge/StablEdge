/** 插件卡用例与截图用的假数据，形状和宿主 `plugin_starter_cards_list` 返回的一致。 */
import type { PluginStarterCard } from "../../../generated/commands";
import { pluginCardId, type PluginCandidate } from "./pluginCards";

export function starterCard(overrides: Partial<PluginStarterCard> = {}): PluginStarterCard {
  return {
    pluginId: "com.example.notes",
    pluginName: "速记本",
    pluginInstalledAt: 1,
    pluginHasIcon: false,
    cardId: "digest",
    label: "把今天的速记整理成一份日报",
    prompt: "把今天的速记整理成一份日报",
    action: "fill",
    declaredAction: "fill",
    canSend: false,
    triggerWorkspaceId: null,
    priority: 0,
    source: "static",
    expiresAt: null,
    background: null,
    chip: null,
    view: null,
    ...overrides,
  };
}

/** 卡位用例：插件 `pluginId` 的第 `n` 张。 */
export function pluginCandidate(pluginId: string, n: number): PluginCandidate {
  const card = starterCard({ pluginId, cardId: String(n) });
  return { id: pluginCardId(pluginId, card.cardId), pluginId, card };
}
