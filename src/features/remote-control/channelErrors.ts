import { CommandError } from "../../platform/invoke";

/**
 * 渠道错误码 → 可读文案的 i18n key。
 *
 * 状态行原样显示错误码时，"令牌错了""网络不通（需要代理）""后台没开权限"三种情况长得一样，
 * 用户只能去猜。表里没有的码仍原样显示，不吞信息。码值与 `docs/error-codes.md` 渠道一节一致。
 */
const CHANNEL_ERROR_I18N: Readonly<Record<string, string>> = {
  CHANNEL_PROVIDER_AUTH_FAILED: "channel.errors.authFailed",
  CHANNEL_PROVIDER_NETWORK_UNREACHABLE: "channel.errors.networkUnreachable",
  CHANNEL_PROVIDER_INTENT_MISSING: "channel.errors.intentMissing",
  CHANNEL_PROXY_URL_INVALID: "channel.errors.proxyInvalid",
};

/** 已知错误码的 i18n key；未知返回 `null`。 */
export function channelErrorKey(code: string | null | undefined): string | null {
  return code ? (CHANNEL_ERROR_I18N[code] ?? null) : null;
}

/** 命令失败时的提示：已知码给可读文案，其余退回原始消息。 */
export function channelErrorMessage(reason: unknown, t: (key: string) => string): string {
  if (CommandError.is(reason)) {
    const key = channelErrorKey(reason.code);
    if (key) return t(key);
  }
  return reason instanceof Error ? reason.message : String(reason);
}
