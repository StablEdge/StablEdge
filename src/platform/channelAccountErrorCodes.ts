/**
 * 渠道账号「这次没跑起来」的原因码，与宿主 `src-tauri/src/channel/codes.rs` 一一对齐。
 * 登记见 `docs/error-codes.md` §22.5。
 *
 * 不并入 `errorCodes.ts`：这些码不走命令错误，只出现在 `channel_account_inbound_status`
 * 返回的 `error_code` 上，由远端控制页映射成账号卡片的标签和提示条。
 */
export const CHANNEL_ACCOUNT_ERROR = {
  /** 账号已启用，但钥匙串里没有凭据。 */
  CHANNEL_ACCOUNT_CREDENTIAL_MISSING: "CHANNEL_ACCOUNT_CREDENTIAL_MISSING",
  /** 凭据录过，但当前身份读不到了：要重新录入凭据或重新扫码。 */
  CHANNEL_ACCOUNT_NEEDS_REAUTH: "CHANNEL_ACCOUNT_NEEDS_REAUTH",
  /** 已带进启动帧，但连接器进程没能起来。 */
  CHANNEL_ACCOUNT_START_FAILED: "CHANNEL_ACCOUNT_START_FAILED",
} as const;

export type ChannelAccountErrorCode =
  (typeof CHANNEL_ACCOUNT_ERROR)[keyof typeof CHANNEL_ACCOUNT_ERROR];

/**
 * 连接器上报的「平台拒绝了凭据」类码（`docs/error-codes.md` §22）：账号连不上时，这几种的
 * 处理办法是重填凭据或重新扫码，提示条给对应按钮；其余连不上的原因（网络、权限）只给说明。
 */
export const CHANNEL_CREDENTIAL_REJECTED_CODES: ReadonlySet<string> = new Set([
  "CHANNEL_PROVIDER_AUTH_FAILED",
  "CHANNEL_PROVIDER_CREDENTIAL_INVALID",
  "CHANNEL_PROVIDER_LARK_AUTH_FAILED",
  "CHANNEL_PROVIDER_QQ_AUTH",
  "CHANNEL_PROVIDER_WECHAT_CREDENTIAL_INVALID",
  // 微信服务端吊销了 bot token：只有重新扫码能恢复（宿主 `send_file_failure.rs` 同样按授权失效处理）。
  "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE",
]);
