import type { TFunction } from "i18next";

/**
 * 连接器上报的通用错误码 → 可读文案。
 *
 * 码由 provider 侧的通用常量给出（`connector_app/net_proxy.py`、各 provider 的 `*_api.py`），
 * 命名不带渠道名，所以这张表对所有渠道生效。最要紧的是把「网络不可达」与「令牌无效」分
 * 开：前者该去查代理，后者该去重填凭据，两者混成一句「启动失败」只会让人反复重填令牌。
 */
export const CHANNEL_ERROR_LABEL_KEYS: Readonly<Record<string, string>> = {
  CHANNEL_PROVIDER_NETWORK_UNREACHABLE: "channel.errorCode.networkUnreachable",
  CHANNEL_PROVIDER_AUTH_FAILED: "channel.errorCode.authFailed",
  CHANNEL_PROVIDER_CREDENTIAL_INVALID: "channel.errorCode.credentialInvalid",
  CHANNEL_PROXY_URL_INVALID: "channel.errorCode.proxyUrlInvalid",
  CHANNEL_PROVIDER_SCOPE_MISSING: "channel.errorCode.scopeMissing",
  CHANNEL_PROVIDER_NOT_IN_CHANNEL: "channel.errorCode.notInChannel",
  CHANNEL_PROVIDER_RATE_LIMITED: "channel.errorCode.rateLimited",
};

/** 认得的码给文案并在括号里保留原码便于对照日志；不认得的原样显示。 */
export function channelErrorLabel(code: string, t: TFunction): string {
  const key = CHANNEL_ERROR_LABEL_KEYS[code];
  return key ? `${t(key, { ns: "kb" })} (${code})` : code;
}
