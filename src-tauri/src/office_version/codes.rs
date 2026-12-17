//! `office_version` 域的 `SerializableError.code` 常量（单一来源）。
//!
//! 与前端 `src/platform/officeErrorCodes.ts` 一一对齐，登记见 `docs/error-codes.md`
//! 「Office 保存与版本」一节。

/// Agent 写 Office 文件前记写前基线（`pre_write`）失败：为了不丢原内容，本次不写入文件。
pub const OFFICE_PRE_WRITE_BASELINE_FAILED: &str = "OFFICE_PRE_WRITE_BASELINE_FAILED";
