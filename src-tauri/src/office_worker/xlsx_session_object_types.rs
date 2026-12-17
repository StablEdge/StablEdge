//! 工作表浮动对象模型（附录 A.5）：图片、图表、形状、文本框、组合、不支持的对象。
//!
//! 批 1 读出和显示，批 4 编辑（`xlsx_move_object` 等 op 直接回写 `XlsxObjectAnchor`）。
//! 锚点单位一律是文件里的 EMU 原值，worker 不换算；前端按 1 px = 9525 EMU 换算。
//! 对象 id = `${drawing 部件路径}#${cNvPr id}`，跨保存稳定。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::xlsx_object_anchor_types::{XlsxEmuPoint, XlsxEmuSize, XlsxObjectAnchor};
use super::xlsx_types::XlsxChartSeries;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxSheetObject {
    pub id: String,
    pub kind: XlsxObjectKind,
    pub name: String,
    /// 取 `descr`，给读屏。
    pub alt_text: Option<String>,
    pub anchor: XlsxObjectAnchor,
    /// 文件里的先后顺序，越大越靠上。
    pub z: u32,
    pub hidden: bool,
    pub rotation_deg: f64,
    pub flip_h: bool,
    pub flip_v: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub picture: Option<XlsxPictureInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub chart: Option<XlsxObjectChart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub shape: Option<XlsxShapeInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub unsupported: Option<XlsxUnsupportedObject>,
    /// group 的子对象；批 1 只按外框画占位，批 4 展开绘制。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub children: Option<Vec<XlsxSheetObject>>,
    /// group 自身的子坐标系（EMU）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub group: Option<XlsxGroupTransform>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum XlsxObjectKind {
    Picture,
    Chart,
    Shape,
    Textbox,
    Group,
    Unsupported,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxGroupTransform {
    pub ch_off: XlsxEmuPoint,
    pub ch_ext: XlsxEmuSize,
}

/// `media_id` = 包内路径（如 `xl/media/image3.png`）；裁剪按 0～1 比例。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxPictureInfo {
    pub media_id: String,
    pub crop: XlsxCrop,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxCrop {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

/// 能画的图表给数据（同 `XlsxChart` 去掉 anchor），画不了的给类型名和标题做占位。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum XlsxObjectChart {
    Unsupported(XlsxUnsupportedChart),
    Data(XlsxObjectChartData),
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxObjectChartData {
    /// `line` / `bar` / `bar_h` / `pie`，同 `XlsxChart::kind`。
    pub kind: String,
    pub title: Option<String>,
    pub categories: Vec<String>,
    pub series: Vec<XlsxChartSeries>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxUnsupportedChart {
    pub unsupported_kind: String,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxShapeInfo {
    pub preset: String,
    pub fill: Option<String>,
    pub line: Option<XlsxShapeLine>,
    pub text: Option<XlsxShapeText>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxShapeLine {
    pub color: Option<String>,
    pub width_px: f64,
    pub dash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxShapeText {
    pub paragraphs: Vec<XlsxShapeParagraph>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxShapeParagraph {
    pub align: XlsxShapeAlign,
    pub runs: Vec<XlsxShapeRun>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum XlsxShapeAlign {
    #[serde(rename = "l")]
    Left,
    #[serde(rename = "ctr")]
    Center,
    #[serde(rename = "r")]
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxShapeRun {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub size_pt: Option<f64>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct XlsxUnsupportedObject {
    pub what: XlsxUnsupportedWhat,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum XlsxUnsupportedWhat {
    Emf,
    Wmf,
    SmartArt,
    Ole,
    FormControl,
    ExternalImage,
    Other,
}
