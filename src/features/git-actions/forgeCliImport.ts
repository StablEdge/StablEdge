/**
 * 从本机命令行工具导入账号（Q-150 / Q-151）里不碰宿主的部分：哪个平台用哪个工具、按钮上写什么、
 * 导入被拒时给什么退路。调宿主的在 `forgeOnboard.ts`。
 */
import type { ForgePlatform } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { isMacOS } from "../../platform/os";
import type { GitNotice } from "./gitActionsNotice";

/** 本机命令行工具：GitHub CLI、GitLab CLI。 */
export type ForgeCliTool = "gh" | "glab";

/** 这个平台能从哪个命令行工具导入；Gitee 没有。 */
export function forgeCliTool(platform: ForgePlatform): ForgeCliTool | null {
  switch (platform) {
    case "github":
      return "gh";
    case "gitlab":
      return "glab";
    default:
      return null;
  }
}

/** 导入按钮的文案（`settings` 命名空间）：按钮上的字，和说明读的是什么的一句话。 */
export const CLI_IMPORT_TEXT: Record<ForgeCliTool, { label: string; hint: string }> = {
  gh: { label: "forge.quick.ghImport", hint: "forge.quick.ghImportHint" },
  glab: { label: "forge.quick.glabImport", hint: "forge.quick.glabImportHint" },
};

/** macOS 上令牌存进钥匙串，说明改用 `*Mac` 词条；Windows 仍是「系统凭据管理器」原文。 */
const CLI_IMPORT_HINT_MAC: Record<ForgeCliTool, string> = {
  gh: "forge.quick.ghImportHintMac",
  glab: "forge.quick.glabImportHintMac",
};

/** 导入按钮说明的词条（`settings` 命名空间），按平台取。 */
export function cliImportHintKey(tool: ForgeCliTool, mac: boolean = isMacOS()): string {
  return mac ? CLI_IMPORT_HINT_MAC[tool] : CLI_IMPORT_TEXT[tool].hint;
}

/** 命令行工具里是它自己定期更换的短期令牌：不导入，当场换一个办法（Q-151）。 */
const EXPIRING_KEYS: ReadonlySet<string> = new Set([
  `gitActions.error.${ERROR_CODE.FORGE_GH_TOKEN_EXPIRING}`,
  `gitActions.error.${ERROR_CODE.FORGE_GLAB_TOKEN_EXPIRING}`,
]);

/** 退路：设备码登录，或粘贴个人令牌。 */
export type ImportFallback = "device" | "token";

/**
 * 导入失败后该给哪个退路；不是「短期令牌」这类失败时没有（返回 `null`，只显示错误）。
 * 这台服务器能用设备码登录（只有 github.com）就给设备码，其余给粘贴个人令牌。
 */
export function importFallback(
  failure: Pick<GitNotice, "key"> | null,
  deviceLogin: boolean,
): ImportFallback | null {
  if (!failure || !EXPIRING_KEYS.has(failure.key)) return null;
  return deviceLogin ? "device" : "token";
}
