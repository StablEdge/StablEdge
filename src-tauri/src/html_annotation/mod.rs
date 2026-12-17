//! HTML 预览注释（0.4.5 §2.28）：宿主侧只负责把注释元素那块画面截下来存成对话附件。
//!
//! 选元素、生成选择器、拼消息标记都在前端；展开成 `<annotation>` 上下文在 sidecar。
//! 契约与上限常量由 `protocol/html-annotation-v1` 生成到 [`generated_contract`]。

pub mod crop;
pub mod generated_contract;

/// 当前平台没有 WebView 原生快照（非 Windows）。前端静默跳过截图，注释照发。
pub const HTML_ANNOTATION_CAPTURE_UNSUPPORTED: &str = "HTML_ANNOTATION_CAPTURE_UNSUPPORTED";
/// 快照、解码、编码或落盘失败。前端跳过截图，注释照发。
pub const HTML_ANNOTATION_CAPTURE_FAILED: &str = "HTML_ANNOTATION_CAPTURE_FAILED";
/// 编码后的截图超过单张上限。前端降质量重试一次，仍超限就不带截图。
pub const HTML_ANNOTATION_CAPTURE_TOO_LARGE: &str = "HTML_ANNOTATION_CAPTURE_TOO_LARGE";
/// 截图区域或 thread_id 不合法（区域落在画面外、尺寸非正、视口宽度非正等）。
pub const HTML_ANNOTATION_INVALID_REGION: &str = "HTML_ANNOTATION_INVALID_REGION";
