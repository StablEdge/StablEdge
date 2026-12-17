/**
 * 团队版专有模块表·账户菜单：StablEdge Me 的空实现（Me 没有余额、充值、企业额度；
 * 侧栏底部用的是 `MeSidebarFooter`，不挂账户菜单）。
 * me 档构建时 vite.config.ts 把 `flavor/teamAccountMenu` 指到这里，导出开源树时替换 `teamAccountMenu.ts`。
 */
import type { TeamAccountMenu } from "./teamTables.types";

const Nothing = () => null;
const noop = () => undefined;

export const TEAM_ACCOUNT_MENU: TeamAccountMenu = {
  PersonalRechargeDialogHost: Nothing,
  PersonalWalletSummary: Nothing,
  RechargeBillSync: Nothing,
  useOpenRechargeDialog: () => noop,
  BudgetExtensionDialogHost: Nothing,
  BudgetExtensionLink: Nothing,
  useOpenBudgetExtensionDialog: () => noop,
  useCanOfferBudgetExtension: () => false,
};
