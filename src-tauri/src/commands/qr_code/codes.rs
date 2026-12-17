//! 二维码画图命令的错误码与上限。
//!
//! 与前端 `src/platform/errorCodes.ts` 的同名常量一一对齐，登记见 `docs/error-codes.md` §12.4。

/// 内容为空或超过 [`QR_CONTENT_MAX_BYTES`]。
pub const QR_CONTENT_INVALID: &str = "QR_CONTENT_INVALID";
/// 内容超出二维码容量，或渲染结果里找不到 `<svg` 起始标签。
pub const QR_RENDER_FAILED: &str = "QR_RENDER_FAILED";

/// 付款链接、登录链接都在几百字节以内；更长的内容没有正当用途，提前拒绝，免得白算。
pub const QR_CONTENT_MAX_BYTES: usize = 2_048;
/// 画布最小边长（像素），与微信扫码一屏原有的尺寸一致。
pub const QR_MIN_DIMENSION_PX: u32 = 220;
/// 渲染器会在 SVG 前带一段 XML 声明，从这个起始标签开始截取。
pub const SVG_OPEN_TAG: &str = "<svg";
/// 码点用前景色，配合前端白纸黑码的纸面（`QR_PAPER_CLASS`）在深浅主题下都能扫。
pub const QR_DARK_COLOR: &str = "currentColor";
pub const QR_LIGHT_COLOR: &str = "transparent";
