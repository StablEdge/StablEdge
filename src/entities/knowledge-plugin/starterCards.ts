/**
 * 插件清单里的新对话示例卡（`contributions.starter_cards` / `starter_provider`）摘要：
 * 安装页、插件详情、设置里的逐个插件开关共用。按 unknown 读，不依赖清单类型的版本。
 */

/** 宿主每个插件最多给几张（静态 + 动态合计，清单 schema 同值）。 */
export const PLUGIN_STARTER_CARDS_MAX = 3;

export interface PluginStarterCardsSummary {
  /** 最多显示几张：只有静态卡时就是静态卡数（不超过上限），有动态卡时是上限。 */
  count: number;
  /** 声明了 `starter_provider`：张数随插件返回变化，文案写「最多 N 张」。 */
  dynamic: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 没声明示例卡时返回 null。 */
export function starterCardsSummary(manifest: unknown): PluginStarterCardsSummary | null {
  const contributions =
    isRecord(manifest) && isRecord(manifest.contributions) ? manifest.contributions : null;
  if (!contributions) return null;
  const declared = Array.isArray(contributions.starter_cards)
    ? contributions.starter_cards.filter(isRecord).length
    : 0;
  const dynamic = isRecord(contributions.starter_provider);
  if (dynamic) return { count: PLUGIN_STARTER_CARDS_MAX, dynamic };
  return declared > 0 ? { count: Math.min(declared, PLUGIN_STARTER_CARDS_MAX), dynamic } : null;
}
