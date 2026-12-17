/**
 * 本机登记类能力域（MCP、CLI、功力包）的判定。单独成文件、不导入任何组件：
 * 已装载区和能力中心只要一个判断，不该为此把各域的分区组件（以及它们拉进来的运行时）一起导入。
 */
import type { AbilityDomain } from "../skills/AbilityCenterNavigation";
import { ABILITY_DOMAIN_CLI } from "./cli/constants";

/** 功力包的能力域键（与 `AbilityDomain` 的 `"packs"` 同值）。 */
export const ABILITY_DOMAIN_PACKS = "packs" satisfies AbilityDomain;

/** 这几个能力域都只有本机一种形态，由 `LocalAbilitySection` 分发。 */
export function isLocalAbilityDomain(domain: AbilityDomain): boolean {
  return domain === "mcp" || domain === ABILITY_DOMAIN_CLI || domain === ABILITY_DOMAIN_PACKS;
}
