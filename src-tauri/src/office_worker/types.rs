use serde::{Deserialize, Serialize};
use specta::Type;

pub mod codes {
    pub const OFFICE_WORKER_UNAVAILABLE: &str = "OFFICE_WORKER_UNAVAILABLE";
    pub const OFFICE_WORKER_REQUEST_FAILED: &str = "OFFICE_WORKER_REQUEST_FAILED";
    pub const OFFICE_INVALID_PAYLOAD: &str = "OFFICE_INVALID_PAYLOAD";
    pub const OFFICE_IO_FAILED: &str = "OFFICE_IO_FAILED";
    /// Excel Canvas 会话打开时路径被文件安全网关拒绝，且原因只是「受限模式下不在允许范围内」
    /// （私有目录、产品目录等其余拒绝仍是 OFFICE_IO_FAILED）。见 `xlsx_session.rs::open_path_error`。
    pub const OFFICE_PATH_DENIED: &str = "OFFICE_PATH_DENIED";
}

pub mod method {
    pub const PPTX_APPLY_CHANGE_SET: &str = "pptx.applyChangeSet";
    pub const PPTX_CREATE_BLANK: &str = "pptx.createBlank";
    pub const PPTX_INSPECT: &str = "pptx.inspect";
    pub const DOCX_APPLY_CHANGE_SET: &str = "docx.applyChangeSet";
    pub const DOCX_CREATE_BLANK: &str = "docx.createBlank";
    pub const DOCX_INSPECT: &str = "docx.inspect";
    #[cfg(feature = "gui")]
    pub const DOCX_UNPROTECTED_COPY: &str = "docx.unprotectedCopy";
    pub const XLSX_APPLY_CHANGE_SET: &str = "xlsx.applyChangeSet";
    pub const XLSX_INSPECT: &str = "xlsx.inspect";
    pub const XLSX_CAPABILITIES: &str = "xlsx.capabilities";
}

// ChangeSet 与 OfficeOp 在 office_op.rs（守单文件行数基线），这里再导出，路径不变。
pub use super::office_op::*;

// PPTX / DOCX 的 worker 请求与结果类型（pptx_types.rs 另含 inspect 与批注类型，docx_types.rs）。
pub use super::docx_types::*;
pub use super::pptx_types::*;
// XLSX 工作簿模型类型拆在 xlsx_types.rs（单文件行数上限），这里统一再导出；op 参数在 xlsx_op_types.rs。
pub use super::{xlsx_op_types::*, xlsx_types::*};
// DOCX 批注修订只读模型（docx_review_types.rs）、写入 op（docx_review_ops.rs）与单元格（docx_table_types.rs）同样拆出。
pub use super::docx_review_ops::*;
pub use super::docx_review_types::*;
pub use super::docx_table_types::*;
// 版式保真 2A 的锚定对象 / 内嵌图片类型（docx_layout_types.rs）。
pub use super::docx_layout_types::*;
// 字体度量 / 字符样式 / 段落样式（docx_style_types.rs）。
pub use super::docx_style_types::*;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxInspectResult {
    pub page: DocxPage,
    pub blocks: Vec<DocxBlock>,
    pub images: Vec<DocxImage>,
    pub twips_per_inch: i32,
    /// 分节信息（每节的页面尺寸/朝向 + 该节包含的块数）。支持横页等多节版式。
    /// 旧数据无此字段时默认空，渲染回退到单一 page。
    #[serde(default)]
    pub sections: Vec<DocxSection>,
    /// 文档用到的字体的系统级度量（字体名 → sfnt 度量）。前端按 Word/WPS 的
    /// GDI 规则用它计算行高；未安装的字体缺席，前端回退 DOM 实测。
    #[serde(default)]
    pub font_metrics: std::collections::HashMap<String, DocxFontMetrics>,
    /// 批注（comments.xml 顺序，含回复链 / 已解决 / 锚点）；没有批注时缺省。
    /// 新增的列表字段都用 Option：specta 对 `Vec::is_empty` 仍生成必填，Option 才是 TS 可选。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comments: Option<Vec<DocxComment>>,
    /// 修订汇总（文档顺序，供上一条 / 下一条与接受拒绝定位）；没有修订时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revisions: Option<Vec<DocxRevision>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub people: Option<Vec<DocxPerson>>,
    /// { 请求字体: [追加在其后的已安装字体…] }：缺字体回退栈 / 东亚槽位西文字体的 CJK 回退。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_fallbacks: Option<std::collections::HashMap<String, Vec<String>>>,
    /// { 请求字体: [西文槽位（ascii / hAnsi）的回退栈] }：只列与 fontFallbacks 不同的缺字体
    /// （WPS 实测：没装、也没有字符集登记的字体，西文按系统西文缺省字体排，东亚字仍按东亚缺省字体）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latin_font_fallbacks: Option<std::collections::HashMap<String, Vec<String>>>,
    /// 文档级断行设置（word/settings.xml）；都没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_settings: Option<DocxLayoutSettings>,
    /// 页眉 / 页脚部件（只为版面）；文档没有时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_footer: Option<DocxHeaderFooterSet>,
    /// 强制执行中的编辑保护（w:settings/w:documentProtection）；没有保护或未强制时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<DocxProtection>,
}

/// 文档编辑保护：edit 是 w:edit 原值（readOnly / comments / trackedChanges / forms，不会是 none）。
/// 原样透传、不收成枚举：Word 以后新增的类型前端按只读兜底，不至于反序列化失败。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxProtection {
    pub edit: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxSection {
    pub page: DocxPage,
    pub block_count: i32,
    /// 本节的页眉 / 页脚设置；文档没有页眉页脚部件时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_footer: Option<DocxSectionHeaderFooter>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxPage {
    pub width_twips: i32,
    pub height_twips: i32,
    pub margin: DocxMargin,
    #[serde(default)]
    pub background_color: Option<String>,
    #[serde(default)]
    pub default_font_family: Option<String>,
    #[serde(default)]
    pub default_size_half_pt: Option<i32>,
    #[serde(default)]
    pub default_line_twips: Option<i32>,
    #[serde(default)]
    pub default_line_rule: Option<String>,
    /// 文档行网格线距（w:docGrid/@w:linePitch，twips）。中文 Word/WPS 会按完整网格行分页。
    #[serde(default)]
    pub doc_grid_line_pitch_twips: Option<i32>,
    /// w:docGrid/@w:type：缺省(default)=无网格；lines/linesAndChars 才对齐行到网格。
    #[serde(default)]
    pub doc_grid_type: Option<String>,
    /// w:docGrid/@w:charSpace：字符网格每字增量（1/4096 磅，可为负）；未写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_grid_char_space: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxMargin {
    pub top_twips: i32,
    pub right_twips: i32,
    pub bottom_twips: i32,
    pub left_twips: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DocxBlock {
    Paragraph {
        id: String,
        text: String,
        runs: Vec<DocxRun>,
        #[serde(default, rename = "numberingText")]
        numbering_text: Option<String>,
        style: Box<DocxParagraphStyle>,
        /// 段落标记修订（w:pPr/w:rPr/w:ins|w:del|w:moveFrom|w:moveTo）。变体字段缺省即 None。
        #[serde(rename = "markRevision", skip_serializing_if = "Option::is_none")]
        mark_revision: Option<DocxRunRevision>,
        /// 段落格式修订（w:pPrChange）。
        #[serde(rename = "formatChange", skip_serializing_if = "Option::is_none")]
        format_change: Option<Box<DocxFormatChange>>,
        /// 段落标记的格式修订（w:pPr/w:rPr/w:rPrChange）。
        #[serde(rename = "markFormatChange", skip_serializing_if = "Option::is_none")]
        mark_format_change: Option<Box<DocxFormatChange>>,
        /// 正文顶层段落的 w14:paraId（8 位大写十六进制）；只在合法且全文唯一时给出，前端据此发稳定 key。
        /// 交给智能体之前由 Python 过滤掉（智能体只认位置 id）。
        #[serde(rename = "paraId", default, skip_serializing_if = "Option::is_none")]
        para_id: Option<String>,
        /// 段落里的锚定对象（文本框 / 浮动图片）；没有时缺省。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        anchors: Option<Vec<DocxAnchor>>,
    },
    Table {
        id: String,
        rows: Vec<DocxTableRow>,
        #[serde(default)]
        align: Option<String>,
        /// w:tblLayout/@w:type（fixed）；没写（自动调整）时缺省。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        layout: Option<String>,
        /// 表格属性修订（w:tblPrChange）。
        #[serde(rename = "formatChange", skip_serializing_if = "Option::is_none")]
        format_change: Option<DocxFormatChange>,
        /// 浮动表格的定位（w:tblpPr）；不是浮动表格时缺省。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating: Option<DocxTableFloat>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRun {
    pub id: String,
    /// 最终版文字（含 w:ins / w:moveTo，不含 w:del / w:moveFrom），与写入路径同口径。
    pub text: String,
    pub style: DocxRunStyle,
    /// run 所在的修订；嵌套时取删除类（del / moveFrom）那层。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<DocxRunRevision>,
    /// 嵌套修订的另一层（如 ins 里套 del 时为那层 ins）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_revision: Option<DocxRunRevision>,
    /// del / moveFrom run 的文字（原始版视图显示），不并入 text。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_text: Option<String>,
    /// 覆盖该 run 的批注 id（按批注起点顺序）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment_ids: Option<Vec<String>>,
    /// 字符格式修订（w:rPrChange）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format_change: Option<DocxFormatChange>,
    /// run 里的内嵌图片（跟在 run 文字后面）；没有时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<DocxRunImage>>,
    /// 页眉 / 页脚里的页码域（结果 run）；不是时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<DocxRunField>,
    /// 注音（w:ruby）：text 只是被注的字，注音字在这里；不是注音 run 时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ruby: Option<DocxRunRuby>,
}

// 表格行 DocxTableRow 与浮动表格定位 DocxTableFloat 在 docx_table_types.rs。
