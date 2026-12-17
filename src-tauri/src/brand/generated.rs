//! 由 scripts/brand-apply.mjs 生成，勿手改。字段说明见 docs/品牌配置.md。

/// 用户可见的产品名：窗口标题、托盘提示、托盘「退出」兜底文案、崩溃提示等。
pub const DISPLAY_NAME: &str = "StablEdge";
/// 是否默认品牌（取 brand.isDefault）。只给 `brand` 模块的覆盖 helper 用。
pub const IS_DEFAULT: bool = true;
