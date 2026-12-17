/**
 * 团队版专有模块表·企业额度：StablEdge Me 的空实现（Me 没有企业额度）。
 * me 档构建时 vite.config.ts 把 `flavor/teamQuota` 指到这里，导出开源树时替换 `teamQuota.ts`。
 */
import type { TeamQuota } from "./teamTables.types";

export const TEAM_QUOTA: TeamQuota = {
  QuotaRefreshButton: () => null,
  BudgetExtensionEntry: () => null,
};
