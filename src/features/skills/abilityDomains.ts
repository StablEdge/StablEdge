/**
 * 能力页的能力域在本系统上有没有。只放类型和判断，不引组件：筛选顶栏和「已装载」编排都问这里。
 */
import { hostHasPlugins } from "../../platform/hostPlugins";

/** 两个分段共用的能力域过滤（筛选顶栏 `AbilityCenterNavigation` 照原样再导出）。 */
export type AbilityDomain = "all" | "packs" | "skills" | "mcp" | "cli" | "plugins";

/** 插件的能力域键（与 `AbilityDomain` 的 `"plugins"` 同值）。 */
export const ABILITY_DOMAIN_PLUGINS = "plugins" satisfies AbilityDomain;

/** 本系统上有没有这个能力域：不开放插件的系统上没有「插件」；`plugins` 不传按本机判定。 */
export function hostHasAbilityDomain(
  domain: AbilityDomain,
  plugins: boolean = hostHasPlugins(),
): boolean {
  return plugins || domain !== ABILITY_DOMAIN_PLUGINS;
}
