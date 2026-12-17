//! 渠道账号「这次没跑起来」的原因码（远端控制页 UI 稿 v4，0.4.5）。
//!
//! 启动连接器时，宿主会把没带进启动帧的账号和原因记进按账号的状态账本
//! （[`super::account_inbound`]），前端经 `channel_account_inbound_status` 查到后，在对应账号
//! 卡片上给出标签和处理按钮。前端镜像在 `src/platform/channelAccountErrorCodes.ts`，登记见
//! `docs/error-codes.md` §22.5。这些码只用于展示，不进 `SerializableError`。

/// 账号已启用，但系统钥匙串里没有它的凭据：从没录过，或已被清除。
pub const CHANNEL_ACCOUNT_CREDENTIAL_MISSING: &str = "CHANNEL_ACCOUNT_CREDENTIAL_MISSING";

/// 凭据录过，但当前身份读不到（凭据登记表标为 `needs_reauth`，或钥匙串读取出错）：
/// 需要重新录入凭据，扫码渠道要重新扫码。
pub const CHANNEL_ACCOUNT_NEEDS_REAUTH: &str = "CHANNEL_ACCOUNT_NEEDS_REAUTH";

/// 凭据齐全、已带进启动帧，但连接器进程没能启动起来。
pub const CHANNEL_ACCOUNT_START_FAILED: &str = "CHANNEL_ACCOUNT_START_FAILED";

// ---- 以下是命令错误码（进 `SerializableError`），登记见 `docs/error-codes.md` §22.6 ----

/// 从已有扫码账号的卡片重新扫码，但扫码人换了一个号。凭据先暂存在宿主内存里，由用户决定
/// 替换这张卡片（`confirm_identity_change = true` 重调）还是另建一张（走建号命令）。
///
/// 0.4.6 起改用这个不带渠道名的码；旧名 `CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED` 宿主不再产生，
/// 图形版和终端客户端仍认一个版本（`WechatReauthDialog.tsx`、`tui/src/protocol/connect.rs`）。
pub const CHANNEL_REAUTH_IDENTITY_CHANGED: &str = "CHANNEL_REAUTH_IDENTITY_CHANGED";
