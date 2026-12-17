//! office-worker 失败响应里的结构化错误码（`{error, code}` 协议）。
//!
//! worker 侧真相源是 `office-worker/worker-errors.mjs::OFFICE_WORKER_ERROR`，两边值必须一致；
//! 前端镜像在 `src/platform/officeErrorCodes.ts`，登记见 `docs/error-codes.md`「Office 保存与版本」。
//! 只透传这里登记过的码：未登记或缺失时归为 `OFFICE_WORKER_REQUEST_FAILED`，
//! 防止 worker 任意字符串污染宿主错误码空间。

use super::types::codes::OFFICE_WORKER_REQUEST_FAILED;

/// ChangeSet 定位目标（形状、段落、run 等）不存在。
pub const OFFICE_TARGET_NOT_FOUND: &str = "OFFICE_TARGET_NOT_FOUND";
/// op.kind 不属于该文档类型或尚未实现。
pub const OFFICE_OP_UNSUPPORTED: &str = "OFFICE_OP_UNSUPPORTED";
/// xlsx：sheet_id / sheet_name 对应的工作表不存在。
pub const OFFICE_SHEET_NOT_FOUND: &str = "OFFICE_SHEET_NOT_FOUND";
/// xlsx：单元格地址不合法。
pub const OFFICE_CELL_REF_INVALID: &str = "OFFICE_CELL_REF_INVALID";
/// xlsx：新工作表名为空、超长、含非法字符或重名。
pub const OFFICE_SHEET_NAME_INVALID: &str = "OFFICE_SHEET_NAME_INVALID";
/// xlsx：不能删除唯一的工作表。
pub const OFFICE_SHEET_DELETE_LAST: &str = "OFFICE_SHEET_DELETE_LAST";
/// op 参数不合法（缺必填字段、空公式等）。
pub const OFFICE_OP_INVALID: &str = "OFFICE_OP_INVALID";
/// docx：逐条接受 / 拒绝的修订与重新扫描的结果对不上（key、位置、类型、作者或日期变了），需重新 inspect。
pub const OFFICE_REVISION_MISMATCH: &str = "OFFICE_REVISION_MISMATCH";
/// docx：批注 / 修订写入后的校验不通过（XML 不良构、w:id 重复、批注锚点或移动区间不成对），整批未写盘。
pub const OFFICE_WRITE_VALIDATION_FAILED: &str = "OFFICE_WRITE_VALIDATION_FAILED";
/// xlsx 会话不存在（空闲超时被关、worker 重启）；前端自动重开并重放草稿。
pub const OFFICE_XLSX_SESSION_GONE: &str = "OFFICE_XLSX_SESSION_GONE";
/// xlsx：工作表大到落盘也放不下（超过 1 GB 的先落盘），提示用外部程序打开。
pub const OFFICE_XLSX_TOO_LARGE: &str = "OFFICE_XLSX_TOO_LARGE";
/// xlsx 会话：query kind 或会话能力还没有登记处理器。
pub const OFFICE_XLSX_NOT_IMPLEMENTED: &str = "OFFICE_XLSX_NOT_IMPLEMENTED";
/// xlsx：zip 结构损坏，或条目解压后 CRC / 长度和目录记录不符；文件需要修复后再打开。
pub const OFFICE_XLSX_ZIP_CORRUPT: &str = "OFFICE_XLSX_ZIP_CORRUPT";
/// docx：文档开了强制编辑保护（w:documentProtection），本次写入不在保护允许的范围内，整批未写盘。
pub const OFFICE_DOC_PROTECTED: &str = "OFFICE_DOC_PROTECTED";
/// docx：Agent 入口（`/secure/office/docx/save`）拦下需要用户单独审批的 op，整批未写盘。
/// 宿主自产，worker 不会返回，所以不进 `REGISTERED`；判定见 `security/server/routes/office_agent_policy.rs`。
pub const OFFICE_OP_REQUIRES_APPROVAL: &str = "OFFICE_OP_REQUIRES_APPROVAL";
/// xlsx：保存请求的 `base_hash` 和磁盘当前内容不一致（打开后文件被 Agent 或别的程序改过），整批未写盘。
/// 宿主自产（`xlsx_save_output.rs`），不进 `REGISTERED`。
pub const OFFICE_XLSX_BASE_CHANGED: &str = "OFFICE_XLSX_BASE_CHANGED";

const REGISTERED: &[&str] = &[
    OFFICE_TARGET_NOT_FOUND,
    OFFICE_OP_UNSUPPORTED,
    OFFICE_SHEET_NOT_FOUND,
    OFFICE_CELL_REF_INVALID,
    OFFICE_SHEET_NAME_INVALID,
    OFFICE_SHEET_DELETE_LAST,
    OFFICE_OP_INVALID,
    OFFICE_REVISION_MISMATCH,
    OFFICE_WRITE_VALIDATION_FAILED,
    OFFICE_XLSX_SESSION_GONE,
    OFFICE_XLSX_TOO_LARGE,
    OFFICE_XLSX_NOT_IMPLEMENTED,
    OFFICE_XLSX_ZIP_CORRUPT,
    OFFICE_DOC_PROTECTED,
];

/// worker 失败响应的 `code` → 宿主错误码：登记过的原样透传，其余兜底。
pub(crate) fn resolve_worker_error_code(code: Option<&str>) -> &'static str {
    code.and_then(|c| REGISTERED.iter().copied().find(|known| *known == c))
        .unwrap_or(OFFICE_WORKER_REQUEST_FAILED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registered_code_passes_through() {
        assert_eq!(
            resolve_worker_error_code(Some(OFFICE_SHEET_NOT_FOUND)),
            OFFICE_SHEET_NOT_FOUND
        );
        assert_eq!(
            resolve_worker_error_code(Some(OFFICE_TARGET_NOT_FOUND)),
            OFFICE_TARGET_NOT_FOUND
        );
    }

    #[test]
    fn unregistered_or_missing_code_falls_back() {
        assert_eq!(
            resolve_worker_error_code(Some("SOMETHING_ELSE")),
            OFFICE_WORKER_REQUEST_FAILED
        );
        assert_eq!(
            resolve_worker_error_code(None),
            OFFICE_WORKER_REQUEST_FAILED
        );
    }
}
