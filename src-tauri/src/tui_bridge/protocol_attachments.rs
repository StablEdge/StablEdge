//! `turn.send.attachments` 的硬上限（GUI 壳协议 v1，桥 1.8.0）。
//!
//! 两个数和 `docs/app-shell/app-shell-v1.source.json` 的 `limits` 是同一组，`npm run check:app-shell`
//! 按 `pub const NAME: 类型 = 数字;` 读这个文件核对两边一致：一行一个、写成字面量，别改写法。
//! 校验实现在 `turn_attachments.rs`。

/// 一轮最多几张图。
pub const MAX_IMAGE_ATTACHMENTS_PER_TURN: usize = 10;
/// 每张图最大字节数（20 MiB，按压缩前的原文件算）。
pub const MAX_IMAGE_ATTACHMENT_BYTES: u64 = 20_971_520;
