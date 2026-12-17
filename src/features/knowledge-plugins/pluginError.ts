import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

type Translate = (key: string) => string;

const PLUGIN_ERROR_I18N: Readonly<Record<string, string>> = {
  [ERROR_CODE.PLUGIN_PACKAGE_UNREADABLE]: "plugins.error.packageUnreadable",
  [ERROR_CODE.PLUGIN_PACKAGE_TOO_LARGE]: "plugins.error.packageTooLarge",
  [ERROR_CODE.PLUGIN_MANIFEST_INVALID]: "plugins.error.manifestInvalid",
  [ERROR_CODE.PLUGIN_FILE_HASH_MISMATCH]: "plugins.error.fileHashMismatch",
  [ERROR_CODE.PLUGIN_APP_VERSION_UNSUPPORTED]: "plugins.error.appVersionUnsupported",
  [ERROR_CODE.PLUGIN_PLATFORM_UNSUPPORTED]: "plugins.error.platformUnsupported",
  [ERROR_CODE.PLUGIN_DEVELOPER_MODE_DISABLED]: "plugins.error.developerModeDisabled",
  [ERROR_CODE.PLUGIN_PUBLISHER_CHANGED]: "plugins.error.publisherChanged",
  [ERROR_CODE.PLUGIN_SIGNATURE_INVALID]: "plugins.error.signatureInvalid",
  [ERROR_CODE.PLUGIN_PACK_FAILED]: "plugins.error.packFailed",
  [ERROR_CODE.PLUGIN_TRUSTED_WORKER_NOT_APPROVED]: "plugins.error.trustedWorkerNotApproved",
};

export function pluginErrorMessage(reason: unknown, t: Translate): string {
  if (!CommandError.is(reason)) return t("plugins.error.generic");
  const key = PLUGIN_ERROR_I18N[reason.code];
  const summary = t(key ?? "plugins.error.generic");
  return `${summary} [${reason.code}] ${reason.message}`;
}
