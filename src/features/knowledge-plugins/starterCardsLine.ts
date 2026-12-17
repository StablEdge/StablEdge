import type { PluginStarterCardsSummary } from "../../entities/knowledge-plugin/starterCards";

/**
 * 「会在新对话页显示示例卡（N 张）」（方案 §4.2）：安装页、插件详情、设置里的逐个插件开关共用，
 * 都在 kb 命名空间。有动态卡时张数随插件返回变化，写「最多 N 张」。
 */
export const STARTER_CARDS_LABEL_KEY = "plugins.starterCards.label";
const STARTER_CARDS_FIXED_KEY = "plugins.starterCards.fixed";
const STARTER_CARDS_DYNAMIC_KEY = "plugins.starterCards.dynamic";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function starterCardsLine(summary: PluginStarterCardsSummary, t: Translate): string {
  const key = summary.dynamic ? STARTER_CARDS_DYNAMIC_KEY : STARTER_CARDS_FIXED_KEY;
  return t(key, { count: summary.count });
}
