import type { AbilityDomain } from "../skills/AbilityCenterNavigation";
import { CliSection } from "./cli/CliSection";
import { ABILITY_DOMAIN_CLI } from "./cli/constants";
import { ABILITY_DOMAIN_PACKS } from "./localAbilityDomain";
import { McpSection } from "./mcp/McpSection";
import { PowerPackSection } from "./power-pack/PowerPackSection";

export interface LocalAbilitySectionProps {
  /** 当前能力域：已装载页传筛选，能力中心传标签，二者在能力页里都汇总成同一个 `domain`。 */
  domain: AbilityDomain;
}

/**
 * 本机登记类能力（MCP、CLI、功力包）的管理页分发：都只有「已装载」一种形态，没有商城，
 * 已装载与能力中心两个分段共用同一块。放在 abilities/ 一层，免得各域互相依赖。
 * 只要判断能力域时从 `./localAbilityDomain` 导入，别从这里导入（会拉进整个分区）。
 */
export function LocalAbilitySection({ domain }: LocalAbilitySectionProps) {
  if (domain === ABILITY_DOMAIN_PACKS) return <PowerPackSection />;
  return domain === ABILITY_DOMAIN_CLI ? <CliSection /> : <McpSection />;
}
