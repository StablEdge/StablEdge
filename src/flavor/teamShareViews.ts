/**
 * 团队版专有模块表·同事分享的界面：StablEdge Me 的空实现（Me 没有同事，这些界面都不出现）。
 * me 档构建时 vite.config.ts 把 `flavor/teamShareViews` 指到这里，导出开源树时替换 `teamShareViews.ts`。
 */
import type { TeamShareViews } from "./teamTables.types";

const Nothing = () => null;

// 标注成接口类型而不是 satisfies：空组件不声明 props，调用方仍按接口传 props。
export const TEAM_SHARE_VIEWS: TeamShareViews = {
  // 没有同事消息独立窗口：Me 不会开出 label 为 colleague-im 的窗口。
  isColleagueImWindow: () => false,
  ColleagueImWindowShell: Nothing,
  ColleagueImMainWindowBridge: Nothing,
  AskShareConfirmCard: Nothing,
  AskTaskDispatchConfirmCard: Nothing,
  TurnShareActions: Nothing,
  UserTurnShareStatus: Nothing,
  AssistantTurnShareStatus: Nothing,
  ColleagueShareThreadHost: Nothing,
  OfferItemModal: Nothing,
  DeclinedOfferModal: Nothing,
};
