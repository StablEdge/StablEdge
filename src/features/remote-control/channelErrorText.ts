import type { TFunction } from "i18next";

const ERROR_CODE_KEY_PREFIX = "channel.errorCode.";

/**
 * 连接器错误码 → 一句人话；没登记的码原样显示。
 *
 * 退回原码而不是一句"未知错误"：码本身就是排障线索，新渠道加了码但文案没跟上时，用户截图
 * 给我们的仍然是能查的东西。
 */
export function channelErrorText(t: TFunction, code: string): string {
  return t(`${ERROR_CODE_KEY_PREFIX}${code}`, { defaultValue: code });
}
