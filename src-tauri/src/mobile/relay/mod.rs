//! 中转模式（中转协议 v2.2）。
//!
//! 手机不在同一局域网时，桌面主动连中转的 control 通道，手机来了再开 accept 通道；
//! 中转只转发密文：应用帧在 Noise_IK 隧道里跑，帧格式与局域网 WSS 完全相同（`protocol.rs`）。
pub mod allowlist;
pub mod backoff;
pub mod codes;
pub mod constants;
pub mod control;
pub mod control_exit;
pub mod dial;
pub mod noise;
pub mod notify_crypto;
mod push_body;
pub mod push_constants;
pub mod push_kind;
pub mod push_send;
mod push_streak;
pub mod record;
pub mod register;
pub mod revoke;
pub mod session;
pub mod sign;

#[cfg(test)]
pub(crate) mod fake_relay;
#[cfg(test)]
pub(crate) mod golden_phone;
#[cfg(test)]
mod test_vectors;
