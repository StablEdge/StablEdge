//! 本地待办里会出现的转发链接形状（与 `collab::share::protocol` 同值，那边转出这里的定义）。

/// 转发的应用内链接前缀；待办的来源链接据此认出「已经加入过待办」的转发。取值按形态在 `product`。
pub const DEEPLINK_PREFIX: &str = crate::product::SHARE_DEEPLINK_PREFIX;
