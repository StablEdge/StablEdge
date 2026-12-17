//! 批 4（打磨）的 XLSX op 参数类型：`OfficeOp` 末尾「批 4」块的结构体变体（设计附录 A.7）。
//! 字段名与发给 worker 的 JSON 一致（snake_case），`kind` 标签由 `OfficeOp` 加。
//!
//! 口径与 `xlsx_op_types.rs` 相同：`sheet_id` 填 sheetId 或工作表名；区域写 "A1:C5"，单格写 "B3"。
//! worker 实现：`office-worker/xlsx-fill-range.mjs`、`xlsx-move-range.mjs`、`xlsx-object-edit.mjs`、
//! `xlsx-image-insert.mjs`。对象移动 / 插入图片的锚点用批 1 的 `XlsxObjectAnchor`（不另定义）。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::xlsx_object_anchor_types::XlsxObjectAnchor;

/// 填充方式：`auto` 按源数据推断序列（数字等差、日期、内置和自定义列表），推断不出就复制；
/// `copy` 原样复制（公式按相对引用平移）；`series` 强制按序列填充。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum XlsxFillMode {
    Auto,
    Copy,
    Series,
}

/// 填充内容：全部 / 只填值和公式（不动目标格样式）/ 只填格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum XlsxFillContent {
    All,
    ValuesOnly,
    FormatsOnly,
}

/// `xlsx_fill_range`：填充柄。`target` 必须包含 `source`，且只向一个方向延伸；目标上限 200 万格。
/// `mode` / `content` 缺省分别为 `auto` / `all`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxFillRangeOp {
    pub sheet_id: String,
    pub source: String,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<XlsxFillMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<XlsxFillContent>,
}

/// `xlsx_move_range`：剪切后粘贴。`source` 整块搬到以 `dest_cell` 为左上角的位置（可跨表，
/// `dest_sheet_id` 缺省为同一张表），全簿指向 source 的公式改指新位置；源区切到合并格的一部分报 OFFICE_OP_INVALID。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxMoveRangeOp {
    pub sheet_id: String,
    pub source: String,
    pub dest_cell: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dest_sheet_id: Option<String>,
}

/// `xlsx_delete_object`：删除顶层浮动对象（图片、图表、形状、组合）。`object_id` 是
/// `${drawing 部件路径}#${cNvPr id}`；别处不再引用的关系和媒体一并删除。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxDeleteObjectOp {
    pub sheet_id: String,
    pub object_id: String,
}

/// `xlsx_move_object`：移动 / 缩放顶层浮动对象，用新锚点整体替换原锚点（可改锚点类型）。
/// 组合只能整组移动，组内子对象按原比例跟随；`object_id` 同 `xlsx_delete_object`。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxMoveObjectOp {
    pub sheet_id: String,
    pub object_id: String,
    pub anchor: XlsxObjectAnchor,
}

/// `xlsx_insert_image`：在工作表上插入一张浮动图片（png / jpeg / gif / bmp / webp，最大 20 MB）。
/// 图片来源二选一：`media_base64` + `mime`（前端选文件后直接给字节），或 `image_path`
/// （Agent 给本机路径，宿主校验后读取）。`name` 缺省为「图片 N」；`alt_text` 写进替代文字。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct XlsxInsertImageOp {
    pub sheet_id: String,
    pub anchor: XlsxObjectAnchor,
    /// 显式写名：specta 的 snake_case 会在 64 前多加一个下划线，和 serde 不一致。
    #[serde(
        rename = "media_base64",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub media_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[cfg(test)]
#[path = "xlsx_polish_ops_tests.rs"]
mod tests;
