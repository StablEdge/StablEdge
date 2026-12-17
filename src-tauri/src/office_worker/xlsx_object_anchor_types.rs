//! 工作表浮动对象的锚点（Excel Canvas 设计附录 A.5，批 1 定义）。
//!
//! 单位一律是文件里的 EMU 原值，worker 不换算；前端按 1 px = 9525 EMU 换算。
//! 批 4 的 `xlsx_move_object` / `xlsx_insert_image` 直接回写这个结构；批 1 读对象时也产出它。

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxObjectAnchor {
    #[serde(rename = "type")]
    pub anchor_type: XlsxAnchorType,
    /// 随格移动缩放 / 只随格移动 / 固定；文件没写时为 null。
    pub edit_as: Option<XlsxAnchorType>,
    /// absolute 时为 null。
    pub from: Option<XlsxAnchorPoint>,
    /// twoCell 才有。
    pub to: Option<XlsxAnchorPoint>,
    /// oneCell / absolute 才有。
    pub ext: Option<XlsxEmuSize>,
    /// absolute 才有。
    pub pos: Option<XlsxEmuPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum XlsxAnchorType {
    TwoCell,
    OneCell,
    Absolute,
}

/// col / row 0 基；偏移是 EMU。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxAnchorPoint {
    pub col: u32,
    pub col_off_emu: f64,
    pub row: u32,
    pub row_off_emu: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEmuSize {
    pub cx: f64,
    pub cy: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxEmuPoint {
    pub x: f64,
    pub y: f64,
}
