/**
 * 第三方 Skill 安装失败时的「去代码托管账号」提示（Q334）。
 *
 * 宿主只用「连接与账号 › 代码托管账号」里的 github.com 账号拉取仓库，不读环境变量、不调 gh：
 * 匿名拉取被拒返回 `FORGE_ACCOUNT_REQUIRED`，账号令牌被拒返回 `FORGE_TOKEN_INVALID`。
 */
import { ERROR_CODE } from "../../platform/errorCodes";
import { isErrorCode } from "../../platform/invoke";

export type ThirdpartyForgeHint = "accountRequired" | "tokenInvalid";

/** 文案键（`skills` 命名空间）。 */
export const THIRDPARTY_FORGE_HINT_KEY: Record<ThirdpartyForgeHint, string> = {
  accountRequired: "thirdparty.forge.accountRequired",
  tokenInvalid: "thirdparty.forge.tokenInvalid",
};
export const THIRDPARTY_FORGE_OPEN_KEY = "thirdparty.forge.open";

export function thirdpartyForgeHint(error: unknown): ThirdpartyForgeHint | null {
  if (isErrorCode(error, ERROR_CODE.FORGE_ACCOUNT_REQUIRED)) return "accountRequired";
  if (isErrorCode(error, ERROR_CODE.FORGE_TOKEN_INVALID)) return "tokenInvalid";
  return null;
}
