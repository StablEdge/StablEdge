//! 错误码（`docs/error-codes.md` §76）、手机回执码与帧类型。
//!
//! - `KB_CLIENT_*` 是宿主内部码，只进日志与 [`super::KbAckError::host_code`]，不发给手机。
//! - 小写回执码是手机随行协议里的 `ack.code`（`docs/手机随行配对方案.md` §6.4、§6.18），
//!   与前端 `bridgeAck.ts` / `bridgeKbErrors.ts` 同值。
//! - 两句中文 message 是协议里沿用的固定兜底文案（与前端逐字一致），手机按回执码出文案，
//!   这两句只在手机没有对应文案时显示。

// ── §76 宿主码 ──
pub const KB_CLIENT_NOT_SIGNED_IN: &str = "KB_CLIENT_NOT_SIGNED_IN";
pub const KB_CLIENT_UNREACHABLE: &str = "KB_CLIENT_UNREACHABLE";
pub const KB_CLIENT_FORBIDDEN: &str = "KB_CLIENT_FORBIDDEN";
pub const KB_CLIENT_NOT_FOUND: &str = "KB_CLIENT_NOT_FOUND";
pub const KB_CLIENT_BAD_REQUEST: &str = "KB_CLIENT_BAD_REQUEST";
pub const KB_CLIENT_CONFLICT: &str = "KB_CLIENT_CONFLICT";
pub const KB_CLIENT_TOO_LARGE: &str = "KB_CLIENT_TOO_LARGE";
pub const KB_CLIENT_INVALID_RESPONSE: &str = "KB_CLIENT_INVALID_RESPONSE";
pub const KB_CLIENT_INTERNAL: &str = "KB_CLIENT_INTERNAL";

// ── 手机回执码 ──
pub const ACK_BAD_REQUEST: &str = "bad_request";
pub const ACK_NOT_FOUND: &str = "not_found";
pub const ACK_FORBIDDEN: &str = "forbidden";
pub const ACK_DESKTOP_UNAVAILABLE: &str = "desktop_unavailable";
pub const ACK_CONFLICT: &str = "conflict";
pub const ACK_TOO_LARGE: &str = "too_large";
pub const ACK_INTERNAL: &str = "internal";

// ── 固定兜底文案（协议沿用，见模块文档） ──
pub(crate) const MSG_SIGNED_OUT: &str = "电脑上没有登录云端账号";
pub(crate) const MSG_UNREACHABLE: &str = "云端暂时无法访问";

// ── 英文 message（与前端同文） ──
pub(crate) const MSG_UNSUPPORTED: &str = "unsupported";
pub(crate) const MSG_NOT_TEXT_DOCUMENT: &str = "not a text document";
pub(crate) const MSG_OFFSET_OUT_OF_RANGE: &str = "offset out of range";
pub(crate) const MSG_INVALID_ENVELOPE: &str = "invalid storage response envelope";
pub(crate) const MSG_INVALID_DATA: &str = "invalid storage response data";
pub(crate) const MSG_FOLDER_DOWNLOAD: &str = "folders cannot be downloaded";
pub(crate) const MSG_OBJECT_UUID_REQUIRED: &str = "object_uuid is required";
pub(crate) const MSG_RENAME_UNSUPPORTED: &str = "rename not supported for files and folders";
pub(crate) const MSG_DELETE_FOLDER: &str = "delete not supported for folders";
pub(crate) const MSG_DOC_CHANGED: &str = "document was changed elsewhere";
pub(crate) const MSG_UPLOAD_INCOMPLETE: &str = "upload did not complete";
pub(crate) const MSG_BAD_ATTACHMENT: &str = "attachment is not a received mobile file";

pub(crate) fn msg_http_status(status: u16) -> String {
    format!("HTTP {status}")
}

pub(crate) fn msg_bad_uuid(field: &str) -> String {
    format!("{field} must be a 32-character hex uuid")
}

pub(crate) fn msg_required(field: &str) -> String {
    format!("{field} is required")
}

pub(crate) fn msg_query_length(max: usize) -> String {
    format!("q length must be 1-{max}")
}

pub(crate) fn msg_name_length(max: usize) -> String {
    format!("name length must be 1-{max} after trim")
}

pub(crate) fn msg_content_length(max: usize) -> String {
    format!("content_md must be at most {max} characters")
}

pub(crate) fn msg_file_too_large(mb: u64) -> String {
    format!("file is larger than {mb} MB")
}

// ── 帧类型（手机随行协议 §6.18） ──
pub const KB_ENTRIES: &str = "kb.entries";
pub const KB_LIST: &str = "kb.list";
pub const KB_TEXTKB: &str = "kb.textkb";
pub const KB_DOCS: &str = "kb.docs";
pub const KB_DOC: &str = "kb.doc";
pub const KB_SEARCH: &str = "kb.search";
pub const KB_FIND: &str = "kb.find";
pub const KB_UPLOAD: &str = "kb.upload";
pub const KB_FOLDER_CREATE: &str = "kb.folder.create";
pub const KB_RENAME: &str = "kb.rename";
pub const KB_DELETE: &str = "kb.delete";
pub const KB_DOC_SAVE: &str = "kb.doc.save";
pub const KB_DOC_CREATE: &str = "kb.doc.create";
pub const KB_TEXTKB_CREATE: &str = "kb.textkb.create";
/// 云盘文件下载复用产物下载的帧（§6.15），`begin` 带 `object_uuid` 时进 [`super::KbClient::kb_fetch_content`]。
pub const KB_DOWNLOAD_BEGIN: &str = "file.download.begin";

/// 只读帧（[`super::KbClient::kb_read`] 接受的 kind）。
pub const KB_READ_TYPES: [&str; 7] = [
    KB_ENTRIES, KB_LIST, KB_TEXTKB, KB_DOCS, KB_DOC, KB_SEARCH, KB_FIND,
];

/// 写帧（[`super::KbClient::kb_write`] 接受的 kind）。
pub const KB_WRITE_TYPES: [&str; 7] = [
    KB_UPLOAD,
    KB_FOLDER_CREATE,
    KB_RENAME,
    KB_DELETE,
    KB_DOC_SAVE,
    KB_DOC_CREATE,
    KB_TEXTKB_CREATE,
];
