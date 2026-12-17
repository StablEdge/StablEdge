/**
 * 团队版专有模块表·个人余额：StablEdge Me 的空实现（Me 没有余额、充值与实名）。
 * me 档构建时 vite.config.ts 把 `flavor/teamBilling` 指到这里，导出开源树时替换 `teamBilling.ts`。
 */
import type { TeamBilling } from "./teamTables.types";

export const TEAM_BILLING: TeamBilling = {
  BalanceInsufficientNotice: () => null,
  isPersonalBalanceInsufficient: () => false,
  RealNameWebButton: () => null,
};
