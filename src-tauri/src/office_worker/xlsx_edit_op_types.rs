//! 批 2（Excel 编辑与保存）的 op 参数：`OfficeOp` 里「批 2」块的结构体变体。
//! 字段名与发给 worker 的 JSON 一致（snake_case），`kind` 标签由 `OfficeOp` 加。
//! 口径与 worker `office-worker/xlsx-op-cells.mjs`、sidecar `office_xlsx/constants.py` 同一份；
//! 经 `xlsx_types.rs` 再导出，对外仍是 `types::*`。

use serde::{Deserialize, Serialize};
use specta::Type;

/// `xlsx_set_range_values`：按「用户输入」写一片格子（编辑器录入、粘贴、删除、撤销都用它）。
/// - `range` 写 "B2:D10" 或 "B2"；`values` 尺寸等于 range，或为 1×1（填满整片）。
/// - 每格：`=` 开头是公式；TRUE / FALSE 是布尔；`#N/A` 等是错误值；纯数字是数字；
///   `'` 开头强制文本并去掉单引号；空串清值、保留样式。
/// - 一次最多 200 万格；尺寸不对报 `OFFICE_OP_INVALID`，整批不写。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxSetRangeValuesOp {
    pub sheet_id: String,
    pub range: String,
    pub values: Vec<Vec<String>>,
}

#[cfg(test)]
#[path = "xlsx_edit_op_types_tests.rs"]
mod tests;
