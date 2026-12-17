/**
 * 模型设置页上写配置失败时给用户看的话（P-006）：按核心回的错误码取文案，不把核心的英文 message
 * 原样显示出来。认不出的码只带上码本身，方便复制排查。
 */
import { MeConfigError } from "./meCoreApi";
import { ME_CORE_ERROR } from "./meCoreTypes";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const TEXT_KEY: Readonly<Record<string, string>> = {
  [ME_CORE_ERROR.IN_USE]: "meCore.error.inUse",
  [ME_CORE_ERROR.CONFIG_REVISION_CONFLICT]: "meCore.error.revisionConflict",
  [ME_CORE_ERROR.CONFIG_NOT_FOUND]: "meCore.error.notFound",
  [ME_CORE_ERROR.CONFIG_CONFLICT]: "meCore.error.conflict",
  [ME_CORE_ERROR.CONFIG_INVALID]: "meCore.error.invalid",
  [ME_CORE_ERROR.VALIDATION]: "meCore.error.invalid",
};

/** 宿主命令错误（`CommandError`）与核心错误都带 `code`；其余只当未知。 */
function errorCode(reason: unknown): string {
  if (reason instanceof MeConfigError) return reason.code;
  if (reason && typeof reason === "object" && "code" in reason) {
    const code = (reason as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

export function meConfigErrorText(t: Translate, reason: unknown): string {
  const code = errorCode(reason);
  const key = TEXT_KEY[code];
  if (key) return t(key);
  return code ? t("meCore.error.other", { code }) : t("meCore.error.unknown");
}

/** 这几种失败说明界面上看到的已经不是最新的配置，失败后也该重读列表。 */
export function isStaleConfigError(reason: unknown): boolean {
  const code = errorCode(reason);
  return code === ME_CORE_ERROR.CONFIG_REVISION_CONFLICT || code === ME_CORE_ERROR.CONFIG_NOT_FOUND;
}
