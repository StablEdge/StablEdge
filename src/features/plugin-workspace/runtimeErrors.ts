import { tWorkspace } from "../../i18n";
import { CommandError } from "../../platform/invoke";
import { SAC_ERROR } from "../../platform/sacErrorCodes";
import { bridgeError } from "./bridgeMessaging";

/** 宿主错误码 → 给用户看的说明（workspace 命名空间）。插件直接显示 `error.message`，所以在桥上换成用户语言。 */
const RUNTIME_ERROR_I18N: Readonly<Record<string, string>> = {
  [SAC_ERROR.RUNTIME_INSTALL_BLOCKED]: "pluginWorkspace.aiRuntime.sacInstallBlocked",
};

/** 宿主 AI 运行时调用的失败交给插件之前，已登记的错误码换成本地化说明；其余原样返回。 */
export function localizeRuntimeError(error: unknown): unknown {
  if (!CommandError.is(error)) return error;
  const key = RUNTIME_ERROR_I18N[error.code];
  return key ? bridgeError(error.code, tWorkspace(key)) : error;
}
