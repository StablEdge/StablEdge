//! `xlsx.session.edit` 的跨进程类型（批 2），形状冻结在
//! `uiux-1118/xlsx-canvas/Excel-Canvas详细设计-11-18.md` 附录 A.1。
//!
//! ops / inverse 用 `XlsxEditOp`：`OfficeOp` 的 xlsx_* 变体（别的 kind 由 worker 报 OFFICE_OP_UNSUPPORTED），
//! 或只在会话里用的快照回滚 `xlsx_session_restore`（结构类 op 的撤销，A.7）。回滚不进 ChangeSet。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::office_op::OfficeOp;
use super::xlsx_session_types::{XlsxBlockKey, XlsxCellType};
use super::xlsx_types::XlsxCellStyle;

/// 前端串行发：`base_rev` 与会话 rev 不一致时 worker 回 OFFICE_OP_INVALID（出现即 bug）。
/// `ops` 为空是轮询：只取后台补算好的格子，rev 不变。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEditRequest {
    pub session_id: String,
    pub base_rev: u32,
    pub ops: Vec<XlsxEditOp>,
    /// 前端当前缓存的块（最多 `xlsx_session_edit::XLSX_EDIT_MAX_CACHED_BLOCKS` 个，可见区优先）；
    /// worker 只回这些块里的变化。
    pub cached_blocks: Vec<XlsxBlockKey>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEditResult {
    pub rev: u32,
    /// 撤销这一批要发回的 op，已倒序，前端整批存进撤销栈。
    pub inverse: Vec<XlsxEditOp>,
    /// 改到的格 + 被重算的格，只含 `cached_blocks` 里的。
    pub patches: Vec<XlsxCellPatch>,
    /// 有变化但不在 `cached_blocks` 里的块，前端标旧。
    pub invalid_blocks: Vec<XlsxBlockKey>,
    /// 布局变了的 sheetId，前端重取 layout 并整表作废块。
    pub layout_changed: Vec<String>,
    /// 增删、改名、隐藏工作表时为 true，前端重取 sheets。
    pub sheets_changed: bool,
    /// 牵连公式太多没当场算完；前端发空 ops 轮询，直到变回 false。
    pub partial: bool,
    /// 样式表新增的条目，接在 `styles[from]` 之后；没有新增为 null。
    pub new_styles: Option<XlsxNewStyles>,
}

/// 会话 edit 的一个 op。先试快照回滚（kind 必须是 `xlsx_session_restore`），再按 `OfficeOp` 解。
/// `OfficeOp` 很大，装箱免得两个变体大小悬殊（clippy large_enum_variant）；Box 对 JSON 和 TS 类型透明。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum XlsxEditOp {
    SessionRestore(XlsxSessionRestoreOp),
    Office(Box<OfficeOp>),
}

/// 结构类 op 的撤销：把会话换回 worker 记的第 `snapshot` 份快照。只在会话里用，保存后作废。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct XlsxSessionRestoreOp {
    pub kind: XlsxSessionRestoreKind,
    pub snapshot: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum XlsxSessionRestoreKind {
    #[serde(rename = "xlsx_session_restore")]
    XlsxSessionRestore,
}

/// 一格的新样子：`XlsxBlockCell` 加上表和行。`deleted` = 这格已清空且没有样式，前端从块里删掉。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCellPatch {
    pub sheet_id: String,
    pub r: u32,
    pub c: u32,
    pub s: u32,
    pub t: XlsxCellType,
    pub v: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub e: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub n: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub f: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub img: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub deleted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxNewStyles {
    pub from: u32,
    pub items: Vec<XlsxCellStyle>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// worker 回的形状（含删格补丁、newStyles 为 null）能解出来。
    #[test]
    fn parses_worker_result() {
        let raw = serde_json::json!({
            "rev": 3,
            "inverse": [{ "kind": "xlsx_set_range_values", "sheet_id": "1", "range": "A1", "values": [["10"]] }],
            "patches": [
                { "sheetId": "1", "r": 0, "c": 0, "s": 1, "t": "n", "v": "5", "n": 5.0 },
                { "sheetId": "1", "r": 1, "c": 0, "s": 0, "t": "s", "v": "", "deleted": true }
            ],
            "invalidBlocks": [{ "sheetId": "2", "br": 0, "bc": 0 }],
            "layoutChanged": [],
            "sheetsChanged": false,
            "partial": false,
            "newStyles": null
        });
        let result: XlsxEditResult = serde_json::from_value(raw).expect("worker result");
        assert_eq!(result.rev, 3);
        assert_eq!(result.inverse.len(), 1);
        assert_eq!(result.patches[1].deleted, Some(true));
        assert!(result.new_styles.is_none());
    }

    /// 快照回滚和普通 op 都能解，并按原样发回 worker。
    #[test]
    fn parses_session_restore_and_office_ops() {
        let raw = serde_json::json!([
            { "kind": "xlsx_session_restore", "snapshot": 2 },
            { "kind": "xlsx_insert_rows", "sheet_id": "1", "start_row": 2, "count": 1 }
        ]);
        let ops: Vec<XlsxEditOp> = serde_json::from_value(raw.clone()).expect("edit ops");
        assert!(matches!(
            ops[0],
            XlsxEditOp::SessionRestore(XlsxSessionRestoreOp { snapshot: 2, .. })
        ));
        assert!(matches!(ops[1], XlsxEditOp::Office(_)));
        assert_eq!(serde_json::to_value(&ops).expect("serialize"), raw);
    }

    /// 未知 kind 两边都解不出来。
    #[test]
    fn rejects_unknown_kind() {
        let raw = serde_json::json!({ "kind": "xlsx_session_unknown", "snapshot": 1 });
        assert!(serde_json::from_value::<XlsxEditOp>(raw).is_err());
    }
}
