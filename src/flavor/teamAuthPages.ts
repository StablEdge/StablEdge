/**
 * 团队版专有模块表·登录页、退出遮罩、加入企业：StablEdge Me 的空实现（Me 不登录，没有登录页和企业）。
 * me 档构建时 vite.config.ts 把 `flavor/teamAuthPages` 指到这里，导出开源树时替换 `teamAuthPages.ts`。
 */
import type { TeamAuthPages } from "./teamTables.types";

const Nothing = () => null;

// 标注成接口类型而不是 satisfies：空组件不声明 props，调用方仍按接口传 props。
export const TEAM_AUTH_PAGES: TeamAuthPages = {
  AuthEntryPage: Nothing,
  LogoutBlockingOverlay: Nothing,
  InviteJoinMenuItem: Nothing,
  InviteJoinDialog: Nothing,
};
