import { ERROR_CODE } from "../../platform/errorCodes";
import { isErrorCode } from "../../platform/invoke";
import type { PluginWorkspaceRecoveryReason } from "./pluginWorkspaceEntries";

/**
 * 宿主打开插件界面前核对包文件没过（入口或界面文件缺失、被改，版本目录不在）：
 * 见 docs/error-codes.md `PLUGIN_PACKAGE_FILES_MISSING`。以前这时界面只剩一片空白。
 */
export function isPluginFilesMissing(error: unknown): boolean {
  return isErrorCode(error, ERROR_CODE.PLUGIN_PACKAGE_FILES_MISSING);
}

/** 打开失败归到哪类恢复：文件缺失单独一类（重试无用），其余仍是可重连的 `open_failed`。 */
export function openFailureReason(error: unknown): PluginWorkspaceRecoveryReason {
  return isPluginFilesMissing(error) ? "files_missing" : "open_failed";
}
