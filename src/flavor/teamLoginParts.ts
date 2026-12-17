/**
 * 团队版专有模块表·登录页里主题层要用的部件：StablEdge Me 的空实现（Me 不登录，没有登录页）。
 * me 档构建时 vite.config.ts 把 `flavor/teamLoginParts` 指到这里，导出开源树时替换 `teamLoginParts.ts`。
 */
import type { TeamLoginParts } from "./teamTables.types";

const Nothing = () => null;

export const TEAM_LOGIN_PARTS: TeamLoginParts = {
  LoginLanguageSwitcher: Nothing,
  LoginBackground: Nothing,
  useLoginBackgroundStill: () => false,
};
