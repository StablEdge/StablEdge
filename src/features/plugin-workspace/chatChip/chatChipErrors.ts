/**
 * 包裹放入失败时的错误码判断，示例卡「引入」和桥方法 `chat.insert_chip` 共用：
 * 示例卡按码换插件卡提示，桥方法按码转成 bridge 错误透传给插件。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { bridgeError } from "../bridgeMessaging";
import { PLUGIN_CHAT_CHIP_ERROR_CODES, type PluginChatChipErrorCode } from "./constants";

const CHAT_CHIP_CODES: ReadonlySet<string> = new Set<string>(PLUGIN_CHAT_CHIP_ERROR_CODES);

function isChatChipCode(code: string): code is PluginChatChipErrorCode {
  return CHAT_CHIP_CODES.has(code);
}

/** 宿主命令错误（`CommandError`）与 bridge 错误都带字符串 `code`。 */
function codeOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

/** 错误是包裹自己的哪一种（插件停用、未声明、资源无效、太大、没有输入框）；别的错误返回 null。 */
export function chatChipErrorCodeOf(error: unknown): PluginChatChipErrorCode | null {
  const code = codeOf(error);
  return code !== null && isChatChipCode(code) ? code : null;
}

/** 落点没有输入框。 */
export function chatChipNoComposerError() {
  return bridgeError(
    PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NO_COMPOSER,
    "no chat composer is mounted",
  );
}

/** 给插件的错误：包裹自己的码原样透传，其余（宿主内部错误）统一报请求失败，不外泄别的码。 */
export function toChatChipBridgeError(error: unknown) {
  const code = chatChipErrorCodeOf(error);
  if (code !== null) {
    return bridgeError(code, error instanceof Error ? error.message : code);
  }
  return bridgeError(
    PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_REQUEST_FAILED,
    "chat chip could not be inserted",
  );
}
