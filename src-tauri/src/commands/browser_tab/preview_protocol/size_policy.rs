//! 不带 Range 时「整块返回」的大小策略。
//!
//! - HTML 页面本身、子资源白名单外的类型：受 `MAX_FULL_RESPONSE_BYTES`（64 MiB）约束；
//! - 页面引用的子资源（脚本 / 模块 / 模型 / 纹理等，见 `PREVIEW_SUBRESOURCE_EXTENSIONS`）：
//!   three.js 的 `FileLoader` 不发 Range，必须能整块拿到，改受
//!   `PREVIEW_SUBRESOURCE_MAX_BYTES`（512 MiB）约束，按块读入后整体返回。
//!
//! 超限时给出具名错误码和写清原因的正文，而不是一个笼统的 413。

use super::codes::{
    PREVIEW_FILE_TOO_LARGE, PREVIEW_PAGE_TOO_LARGE, PREVIEW_READ_BUFFER_UNAVAILABLE,
    PREVIEW_SUBRESOURCE_TOO_LARGE,
};
use super::constants::{
    MIB, PREVIEW_PAGE_EXTENSIONS, PREVIEW_READ_CHUNK_BYTES, PREVIEW_SUBRESOURCE_EXTENSIONS,
    PREVIEW_SUBRESOURCE_MAX_BYTES,
};
use super::range::PreviewLimits;
use axum::http::StatusCode;
use std::path::Path;

/// 子资源整块返回的上限与读块大小；测试里可注入更小的值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SubresourcePolicy {
    pub max_full_bytes: u64,
    pub read_chunk_bytes: u64,
}

impl Default for SubresourcePolicy {
    fn default() -> Self {
        Self {
            max_full_bytes: PREVIEW_SUBRESOURCE_MAX_BYTES,
            read_chunk_bytes: PREVIEW_READ_CHUNK_BYTES,
        }
    }
}

/// 文件按哪一类大小上限处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SizeClass {
    /// HTML 页面本身。
    Page,
    /// 页面引用的子资源（白名单）。
    Subresource,
    /// 其余类型。
    Other,
}

fn ext_in(path: &Path, list: &[&str]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| list.iter().any(|known| known.eq_ignore_ascii_case(ext)))
}

/// 按扩展名（大小写不敏感）归类。
pub(crate) fn size_class(path: &Path) -> SizeClass {
    if ext_in(path, PREVIEW_PAGE_EXTENSIONS) {
        SizeClass::Page
    } else if ext_in(path, PREVIEW_SUBRESOURCE_EXTENSIONS) {
        SizeClass::Subresource
    } else {
        SizeClass::Other
    }
}

/// 该文件实际使用的上限：子资源把整块上限换成 `policy.max_full_bytes`，Range 截短不变。
pub(crate) fn effective_limits(
    class: SizeClass,
    limits: &PreviewLimits,
    policy: &SubresourcePolicy,
) -> PreviewLimits {
    match class {
        SizeClass::Subresource => PreviewLimits {
            max_full_bytes: policy.max_full_bytes,
            ..*limits
        },
        SizeClass::Page | SizeClass::Other => *limits,
    }
}

/// 一次带具名错误码的拒绝：状态码、错误码、给用户看的原因（中英双语正文）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PreviewRefusal {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

fn mib(bytes: u64) -> u64 {
    bytes / MIB
}

/// 不带 Range、超过整块上限时的拒绝原因。`limit` 是这次实际生效的上限。
pub(crate) fn too_large_refusal(class: SizeClass, limit: u64) -> PreviewRefusal {
    let limit = mib(limit);
    let (code, message) = match class {
        SizeClass::Page => (
            PREVIEW_PAGE_TOO_LARGE,
            format!(
                "HTML 页面文件超过 {limit} MiB，预览不加载这么大的页面。请把大段内联数据（base64 图片、\
                 模型、JSON）移到单独的文件后再预览。\n\
                 The HTML page is larger than {limit} MiB, which preview does not load. Move large \
                 inline data (base64 images, models, JSON) into separate files and preview again."
            ),
        ),
        SizeClass::Subresource => (
            PREVIEW_SUBRESOURCE_TOO_LARGE,
            format!(
                "文件超过 {limit} MiB，预览协议无法一次返回。建议拆分或压缩模型 / 纹理（例如 Draco、\
                 KTX2），或改用分段（Range）请求。\n\
                 The file is larger than {limit} MiB and cannot be returned in one response. Split \
                 or compress the model / texture (e.g. Draco, KTX2), or request it with Range."
            ),
        ),
        SizeClass::Other => (
            PREVIEW_FILE_TOO_LARGE,
            format!(
                "文件超过 {limit} MiB，且不是页面脚本、样式、图片、字体、音视频或 3D 模型这类资源，\
                 只能用分段（Range）请求读取。\n\
                 The file is larger than {limit} MiB and is not a page script, style, image, font, \
                 media or 3D asset; it can only be read with Range requests."
            ),
        ),
    };
    PreviewRefusal {
        status: StatusCode::PAYLOAD_TOO_LARGE,
        code,
        message,
    }
}

/// 申请不到与文件等大的读缓冲区。
pub(crate) fn buffer_refusal(bytes: u64) -> PreviewRefusal {
    let size = mib(bytes);
    PreviewRefusal {
        status: StatusCode::SERVICE_UNAVAILABLE,
        code: PREVIEW_READ_BUFFER_UNAVAILABLE,
        message: format!(
            "内存不足，无法一次读入这个约 {size} MiB 的文件。请关闭占用内存较多的程序后刷新，\
             或压缩该文件。\n\
             Not enough memory to read this ~{size} MiB file at once. Close memory-heavy \
             programs and reload, or compress the file."
        ),
    }
}

/// 进程级在途字节预算已满（同时整块读取的大文件太多），与缓冲区申请失败共用错误码。
pub(crate) fn budget_refusal(bytes: u64) -> PreviewRefusal {
    let size = mib(bytes);
    PreviewRefusal {
        status: StatusCode::SERVICE_UNAVAILABLE,
        code: PREVIEW_READ_BUFFER_UNAVAILABLE,
        message: format!(
            "页面同时请求的大文件太多，暂时无法再读入这个约 {size} MiB 的文件。请稍后刷新，\
             或压缩 / 按需加载大文件。\n\
             Too many large files are being loaded at once; this ~{size} MiB file cannot be \
             read right now. Reload later, or compress / lazy-load the large files."
        ),
    }
}
