//! 受信设备凭证（device trust，Q-104 丙，契约见 UB `0.4.5-device-trust-contract.md` v1.2）。
//!
//! 账号被他人撞库锁住时，本人在常用设备上仍能登录：UB 在登录成功时下发一张「账号 × 设备」
//! 凭证，之后 `op=login` / `op=change_password` 带上它，UB 就只看这台设备自己的失败计数。
//!
//! # 为什么由宿主经手
//!
//! 凭证原值只在宿主进程里出现：宿主从 keyring 读出、注入请求头、从响应里取出新值写回
//! keyring，交给前端的响应已剔除这两个字段（[`body::take_issued`]）。前端只拿到「登录成功与否」
//! 这一层结果，凭证不进前端内存、不进 Sidecar、不落盘、不写日志；日志里最多出现有 / 无凭证。
//!
//! # 不报错
//!
//! 凭证无效、过期、被吊销、属于别的账号时 UB 一律按「没带」处理，登录照常成功并下发新值；
//! 旧 UB 不下发字段时保持原行为。所以本模块读写 keyring 失败也只记日志，绝不让登录失败。

mod body;
mod keys;
mod purge;
mod relay;
mod types;
mod vault;

#[cfg_attr(feature = "me", allow(unused_imports))]
pub use purge::{purge_account, PurgeAccount};
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use relay::relay;
#[cfg_attr(feature = "me", allow(unused_imports))]
pub use types::{DeviceTrustOp, DeviceTrustOpRequest, DeviceTrustOpResponse};

/// 携带凭证的请求头名（契约 §4）。
pub const DEVICE_TRUST_HEADER: &str = "X-Device-Trust";
/// 本机还没有该账号的凭证时请求头的固定值：不能留空，UB 靠这个头决定在 body 里下发新凭证。
pub const DEVICE_TRUST_REQUEST_SENTINEL: &str = "request";
/// 登录成功响应 `data` 里的新凭证字段（契约 §3）。
pub const RESPONSE_TOKEN_FIELD: &str = "device_trust_token";
/// 登录成功响应 `data` 里的新凭证到期时间字段（ISO8601 UTC）。
pub const RESPONSE_EXPIRES_FIELD: &str = "device_trust_expires_at";
/// 凭证长度上限。契约格式是 47 个字符；放宽到这里是给 UB 换格式留余量，再长就不收（防止写爆 keyring）。
pub const MAX_TOKEN_LEN: usize = 256;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_purge;
#[cfg(test)]
mod tests_relay;
