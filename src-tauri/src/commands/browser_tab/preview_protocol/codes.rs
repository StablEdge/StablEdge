//! `stabledge-preview` 协议的具名错误码（放在响应头 `PREVIEW_ERROR_CODE_HEADER`）。
//! 登记见 `docs/error-codes.md` §29；上限常量见 `constants.rs`。

/// HTML 页面本身超过 `MAX_FULL_RESPONSE_BYTES`。
pub(crate) const PREVIEW_PAGE_TOO_LARGE: &str = "PREVIEW_PAGE_TOO_LARGE";

/// 子资源白名单外的文件不带 Range 且超过 `MAX_FULL_RESPONSE_BYTES`。
pub(crate) const PREVIEW_FILE_TOO_LARGE: &str = "PREVIEW_FILE_TOO_LARGE";

/// 子资源不带 Range 且超过 `PREVIEW_SUBRESOURCE_MAX_BYTES`。
pub(crate) const PREVIEW_SUBRESOURCE_TOO_LARGE: &str = "PREVIEW_SUBRESOURCE_TOO_LARGE";

/// 整块读取时申请不到与文件等大的缓冲区，或进程级在途字节预算
/// （`PREVIEW_INFLIGHT_READ_BUDGET_BYTES`）已满。
pub(crate) const PREVIEW_READ_BUFFER_UNAVAILABLE: &str = "PREVIEW_READ_BUFFER_UNAVAILABLE";
