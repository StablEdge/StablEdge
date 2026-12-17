/**
 * 团队版专有模块表·实名、会话失效、改密结果：StablEdge Me 的空实现（Me 不登录、不实名，没有会话可失效）。
 * me 档构建时 vite.config.ts 把 `flavor/teamAuth` 指到这里，导出开源树时替换 `teamAuth.ts`。
 */
import type { TeamAuth } from "./teamTables.types";

const Nothing = () => null;

// 标注成接口类型而不是 satisfies：空实现不声明参数，调用方仍按接口传参。
export const TEAM_AUTH: TeamAuth = {
  RealNameRequiredNotice: Nothing,
  RealNameWebAction: Nothing,
  isRealNameRequiredToolOutput: () => false,
  // Me 没有实名，走不到这两条；照填同名语言键，万一用到也显示得出字，不会是空白。
  realNameRequiredKey: "realName.required",
  realNameRequiredQualifiedKey: "auth:realName.required",
  deadSessionSource: { PRECHECK: "precheck", STREAM: "stream" },
  takeOverCredentialError: () => false,
  takeOverPasswordChanged: () => {},
  rearmCredentialSessionLogout: () => {},
  isCredentialNotAuthenticated: () => false,
  // 没有改密：按「当前会话保留」处理，不会触发登出。
  parseChangePasswordResult: () => ({ currentSessionKept: true, revokedOtherSessions: null }),
};
