/**
 * Linux 应用内更新的错误码在界面上怎么处理：给哪句文案、宿主是不是已经丢掉了安装包、
 * 后台下载失败时要不要直接请用户手动安装。纯函数，不碰宿主。
 *
 * 取错误码不用 `CommandError.is`：这几个函数也在 Windows 那条路的错误处理里跑，
 * 单测会把 `platform/invoke` 整个换掉，这里只按形状读 `code`。
 */
import { UPDATE_LINUX_ERROR, UPDATE_STAGING_ERROR } from "../../platform/updateStagingErrorCodes";

/** 认不出的错误码（或者没有码）时的文案。 */
export const HOST_UPDATE_ERROR_FALLBACK_KEY = "updates.linux.error.generic";

/** 错误码 → `shell` 命名空间里的文案 key。 */
const HOST_UPDATE_ERROR_KEYS: Readonly<Record<string, string>> = {
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING]: "updates.linux.error.helperMissing",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_ELEVATOR_MISSING]: "updates.linux.error.elevatorMissing",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_REQUEST]: "updates.linux.error.badRequest",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_SIGNATURE]: "updates.linux.error.badSignature",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_PACKAGE]: "updates.linux.error.badPackage",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_NOT_NEWER]: "updates.linux.error.notNewer",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_SYSTEM_STATE]: "updates.linux.error.systemState",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_UNKNOWN_KEY]: "updates.linux.error.unknownKey",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_PACKAGE_HELD]: "updates.linux.error.packageHeld",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_PKG_MANAGER_BUSY]: "updates.linux.error.pkgManagerBusy",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED]: "updates.linux.error.installFailed",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_NO_SPACE]: "updates.linux.error.noSpace",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_INCOMPLETE]: "updates.linux.error.installIncomplete",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_BUSY]: "updates.linux.error.helperBusy",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_AUTH_CANCELLED]: "updates.linux.error.authCancelled",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_AUTH_FAILED]: "updates.linux.error.authFailed",
  [UPDATE_LINUX_ERROR.UPDATE_LINUX_UNKNOWN_RESULT]: "updates.linux.error.unknownResult",
  [UPDATE_STAGING_ERROR.UPDATE_STAGING_PACKAGE_UNSUPPORTED]: "updates.linux.error.unsupported",
  [UPDATE_STAGING_ERROR.UPDATE_STAGING_DOWNLOAD_FAILED]: "updates.linux.error.download",
  [UPDATE_STAGING_ERROR.UPDATE_STAGING_WRITE_FAILED]: "updates.linux.error.write",
  [UPDATE_STAGING_ERROR.UPDATE_STAGING_VERSION_UNAVAILABLE]: "updates.linux.error.versionChanged",
  [UPDATE_STAGING_ERROR.UPDATE_STAGED_NOT_FOUND]: "updates.linux.error.notStaged",
  [UPDATE_STAGING_ERROR.UPDATE_STAGING_IN_PROGRESS]: "updates.linux.error.inProgress",
};

/** 宿主已经丢掉了安装包（包本身不能用，或者已经不在）：重试要从头下载。 */
const DISCARDED_PACKAGE_CODES: ReadonlySet<string> = new Set([
  UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_SIGNATURE,
  UPDATE_LINUX_ERROR.UPDATE_LINUX_BAD_PACKAGE,
  UPDATE_LINUX_ERROR.UPDATE_LINUX_NOT_NEWER,
  UPDATE_STAGING_ERROR.UPDATE_STAGED_NOT_FOUND,
]);

/** 宿主错误信息里带包管理器输出的最后一段：界面把原文放在文案下面。 */
const DETAIL_CODES: ReadonlySet<string> = new Set([
  UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED,
  UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_INCOMPLETE,
]);

/** 这个构建或这台机器根本装不了：后台下载失败时直接把更新窗口弹给用户，让他手动安装。 */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  UPDATE_STAGING_ERROR.UPDATE_STAGING_PACKAGE_UNSUPPORTED,
  UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING,
]);

/** 宿主命令失败时的错误码；不是宿主的错误（没有字符串 `code`）时为 `null`。 */
export function hostErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const { code } = error;
  return typeof code === "string" && code.length > 0 ? code : null;
}

/** 错误码对应的文案 key（`shell` 命名空间）。 */
export function hostUpdateErrorKey(code: string | null): string {
  return (code !== null && HOST_UPDATE_ERROR_KEYS[code]) || HOST_UPDATE_ERROR_FALLBACK_KEY;
}

export function discardsStagedPackage(code: string | null): boolean {
  return code !== null && DISCARDED_PACKAGE_CODES.has(code);
}

export function carriesHelperDetail(code: string | null): boolean {
  return code !== null && DETAIL_CODES.has(code);
}

export function isHostInstallUnavailable(error: unknown): boolean {
  const code = hostErrorCode(error);
  return code !== null && UNAVAILABLE_CODES.has(code);
}
