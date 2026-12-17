//! Office 文档（`/doc`）与媒体（`/media`）的线上常量（支2b）：字面值逐字照抄宿主
//! `tui_bridge/protocol_office.rs`、`protocol_media.rs`，`doc/doc_tests.rs` 钉住。能力串在
//! [`super::host_info`]（[`super::host_info::OFFICE_READ`] 等），宿主必须明确列出才算有。

/// 方法名。
pub mod methods {
    /// `{path, thread_id?}` → `{items: [OfficeVersionRecord]}`（字段 camelCase，按时间倒序）。
    pub const OFFICE_VERSIONS_LIST: &str = "office.versions.list";
    /// `{path, thread_id, version_id, confirm}` → `{restored, preRestoreVersionId}`。
    pub const OFFICE_VERSIONS_RESTORE: &str = "office.versions.restore";
    /// `{path, thread_id?}` → `{kind, path, …摘要}`。
    pub const OFFICE_INSPECT: &str = "office.inspect";
    /// `{path, range, sheet?, thread_id?}` → `{sheetName, range, truncated, rows: [{r, cells: [{c, v}]}]}`。
    pub const OFFICE_XLSX_READ_RANGE: &str = "office.xlsx.read_range";
    /// `{path, query}` → `{result, sheets}`；本端只发 `find`。
    pub const OFFICE_XLSX_QUERY: &str = "office.xlsx.query";
    /// `{path}` → `{opened, app: {id, label}}`。
    pub const OFFICE_OPEN_EXTERNAL: &str = "office.open_external";
    /// `{src, dest}` → `{path}`。
    pub const MEDIA_SAVE_COPY: &str = "media.save_copy";
    /// `{thread_id, path, start?, end?, speakers?, timestamps?, formats?, language?}` → `{job_id}`。
    pub const MEDIA_TRANSCRIBE: &str = "media.transcribe";
}

/// 推送事件名。
pub mod events {
    /// `{job_id, stage}`：`done` 带 `result`，`failed` 带 `code`、`message`、`retryable`。
    pub const MEDIA_TRANSCRIBE_PROGRESS: &str = "media.transcribe_progress";
}

/// `media.transcribe_progress` 的 `stage` 取值。
pub mod stages {
    pub const DONE: &str = "done";
    pub const FAILED: &str = "failed";
}

/// 文档种类（`office.inspect` 应答的 `kind`）。
pub mod kinds {
    pub const DOCX: &str = "docx";
    pub const XLSX: &str = "xlsx";
    pub const PPTX: &str = "pptx";
}

/// `office.open_external` 应答里 `app.id` 为它时，用的是系统默认程序（`label` 不用显示）。
pub const APP_SYSTEM: &str = "system";

/// 恢复版本的确认开关（同能力管理面）。
pub const PARAM_CONFIRM: &str = "confirm";
