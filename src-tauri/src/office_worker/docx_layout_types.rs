//! DOCX 版式保真（阶段 2A）新增的 inspect 模型类型：段落锚定对象（文本框 / 浮动图片）与 run 内嵌图片。
//! 由 `types.rs` 再导出。字段形状与 office-worker `docx-anchors.mjs` 输出一致（camelCase）；
//! EMU 长度用 f64：VML 换算后理论上可能不是整数，且 i64 在 specta 导出 TS 时不可用。
//! 另含页眉 / 页脚部件及其绘制用的字段（页码域、图文框、部件图片）；TS 类型由 codegen 生成，不手写。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::types::DocxBlock;

/// 锚定对象一个方向上的定位：relativeFrom 参照 + 偏移（EMU）或对齐（left / center / right / top / bottom …）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxAnchorPosition {
    pub relative_from: String,
    #[serde(default)]
    pub offset_emu: Option<f64>,
    #[serde(default)]
    pub align: Option<String>,
}

/// 四边长度（EMU）：文本框内边距（insetsEmu）、环绕文字距离（distEmu）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxEmuBox {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

/// 段落里的锚定对象（文本框 / 浮动图片 / 形状）。尺寸、偏移都是 EMU。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxAnchor {
    pub id: String,
    /// textBox / image / shape。
    pub kind: String,
    /// inline / none / square / tight / through / topAndBottom。
    pub wrap: String,
    pub behind_doc: bool,
    pub width_emu: f64,
    pub height_emu: f64,
    #[serde(default)]
    pub horizontal: Option<DocxAnchorPosition>,
    #[serde(default)]
    pub vertical: Option<DocxAnchorPosition>,
    #[serde(default)]
    pub insets_emu: Option<DocxEmuBox>,
    /// 十六进制颜色（不带 #）；"none" = 不填充 / 无线条；null = 文档未指定。
    #[serde(default)]
    pub fill_color: Option<String>,
    #[serde(default)]
    pub line_color: Option<String>,
    #[serde(default)]
    pub line_width_emu: Option<f64>,
    /// 文本框内容块（段落 / 表格），不可编辑、不进修订列表。
    #[serde(default)]
    pub blocks: Vec<DocxBlock>,
    /// 环绕文字距离（wp:anchor distT/B/L/R、VML mso-wrap-distance-*）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dist_emu: Option<DocxEmuBox>,
    /// 浮动图片的图片关系 id（对应 inspect images[].relationshipId）；文本框没有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relationship_id: Option<String>,
    /// 文字不自动换行（wps:bodyPr wrap="none"、VML mso-wrap-style:none）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_wrap: Option<bool>,
    /// 根据文字调整形状大小（a:spAutoFit、VML v:textbox mso-fit-shape-to-text）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_fit: Option<bool>,
    /// 顺时针旋转角度（度；VML rotation、a:xfrm/@rot），绕形状中心转。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_deg: Option<f64>,
    /// 填充不透明度 0~1（VML v:fill/@opacity、a:alpha）；没写 = 不透明。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_opacity: Option<f64>,
    /// 艺术字（VML v:textpath，常见的文字水印）：用 fillColor 填充。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_art: Option<DocxWordArt>,
    /// 图片亮度 / 对比度调整（常见的冲蚀图片水印）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_adjust: Option<DocxImageAdjust>,
    /// 形状的几何类别；目前只有 "line"（DrawingML prstGeom line / 直线连接符、VML v:line），
    /// 从外框左上角画到右下角。没写 = 按矩形框处理。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry: Option<String>,
    /// 水平 / 垂直翻转（a:xfrm/@flipH、@flipV；VML v:line 的 from / to 反向时折算）。
    /// 直线翻转后改为从另一对角画。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_h: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_v: Option<bool>,
}

/// 艺术字的文字（VML v:textpath/@string 与它的 style）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxWordArt {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    /// 文字拉伸铺满形状框（v:shapetype 的 v:textpath/@fitshape，水印都是）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit_shape: Option<bool>,
    /// 按字形墨迹上下裁边再铺满（v:textpath/@trim）：不留行高里的上下空白，字更高。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim: Option<bool>,
}

/// 图片亮度 / 对比度，各 -1~1（0 = 不变）。DrawingML a:lum bright / contrast 直接换算；
/// VML 的 blacklevel / gain 按同一含义折算（冲蚀 = 亮度 +0.7、对比度 -0.7）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxImageAdjust {
    pub brightness: f64,
    pub contrast: f64,
}

/// 自定义制表位（w:tabs/w:tab）：kind 为 left / center / right / decimal / bar …，位置 twips。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxTabStop {
    pub kind: String,
    pub pos_twips: i32,
    #[serde(default)]
    pub leader: Option<String>,
}

/// 段落边框的一条线（w:pBdr 下的边，已按样式链合并）。长度单位见字段名；widthPt 是这条线占的高度 / 宽度。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphBorderEdge {
    /// w:val：single / double / dotted / dashed / wave …
    pub style: String,
    /// 十六进制颜色（不带 #）；null = 跟随文字颜色。
    #[serde(default)]
    pub color: Option<String>,
    /// w:sz（1/8 磅）。
    pub size_eighth_pt: f64,
    pub space_pt: f64,
    pub width_pt: f64,
}

/// 段落要画的边框线（office-worker `docx-paragraph-borders.mjs` 已按相邻段合并成组结算）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphBorders {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top: Option<DocxParagraphBorderEdge>,
    /// 组尾的下边框，或组内的 between 线。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom: Option<DocxParagraphBorderEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<DocxParagraphBorderEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<DocxParagraphBorderEdge>,
    /// 没有 top 线时首行上方的留白（磅）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pad_top_pt: Option<f64>,
    /// 组内的段落排到页首时改画的上边框。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_top: Option<DocxParagraphBorderEdge>,
}

/// 文档级断行设置（word/settings.xml），字段都只在文档写了时才有（阶段 2B）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxLayoutSettings {
    /// w:compat/w:compatSetting compatibilityMode。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compat_mode: Option<i32>,
    /// w:characterSpacingControl：doNotCompress / compressPunctuation / compressPunctuationAndJapaneseKana。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character_spacing_control: Option<String>,
    /// w:defaultTabStop（twips）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_tab_stop_twips: Option<i32>,
    /// w:noPunctuationKerning：写了（未显式关）= 不做相邻标点挤压。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_punctuation_kerning: Option<bool>,
    /// w:compat/w:adjustLineHeightInTable：写了 = 单元格里的行也对齐文档网格。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adjust_line_height_in_table: Option<bool>,
    /// w:compat/w:useAltKinsokuLineBreakRules：写了 = WPS 不做行尾标点悬挂（y21）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_alt_kinsoku_line_break_rules: Option<bool>,
}

/// run 里的内嵌图片（wp:inline / 非绝对定位 VML）：跟在 run 文字后面，按尺寸占行内位置。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRunImage {
    pub relationship_id: String,
    pub width_emu: f64,
    pub height_emu: f64,
}

/// 正文 / 页眉页脚部件引用的图片部件（office-worker `docx-images.mjs`）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxImage {
    pub id: String,
    pub relationship_id: String,
    pub path: String,
    pub data_base64: String,
    /// 文件头魔数判定的 MIME（认不出时按扩展名，都不行为缺省）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    /// 浏览器 <img> 能否直接绘制（EMF / WMF / TIFF 等为 false，渲染层画占位框）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawable: Option<bool>,
    /// 外链图片（TargetMode="External"，不读数据）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external: Option<bool>,
}

/// 要按所在页重算的域（office-worker `docx-page-fields.mjs`；页眉页脚和正文都有）：run 的 text 仍是文件里存的旧值，版面层按所在页重算。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRunField {
    /// page / numPages / sectionPages / styleRef / date / time；认不出的不输出（显示存的旧值）。
    pub kind: String,
    /// 域的参数：styleRef 是被引用的段落样式 id（worker 已按样式名 / 标题级别解析好）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub argument: Option<String>,
    /// STYLEREF 的 \l 开关：从本页底往上找（缺省从上往下）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_bottom: Option<bool>,
    /// 日期时间格式（\@ 开关的原样图样，如 yyyy年M月d日）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// 域开关指定的格式（与 w:pgNumType/@w:fmt 同一套名字，另有 hex）；没写时 page 跟节的格式，其余为阿拉伯数字。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// 同一个域的第二个及以后的结果 run：不显示。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continued: Option<bool>,
}

/// 页眉 / 页脚里的图文框（w:framePr，常见的居中页码；office-worker `docx-frames.mjs`）：不占流的高度，按定位属性画。
/// 定位属性是文件原值（长度为 twips），没写的缺省；缺省值由版面层按 WPS 实测结算。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterFrame {
    /// 在流里的位置：它后面那个流块在部件 `blocks` 里的序号（在最后时 = blocks 的长度）。
    pub before: i32,
    /// 框里的块（连着的、framePr 相同的段落是同一个框）。
    pub blocks: Vec<DocxBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_twips: Option<i32>,
    /// w:hRule：exact / atLeast / auto。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_rule: Option<String>,
    /// w:hAnchor / w:vAnchor：text / margin / page。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_anchor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_anchor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y_twips: Option<i32>,
    /// w:xAlign：left / center / right / inside / outside；w:yAlign：top / center / bottom / inline 等。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y_align: Option<String>,
    /// w:wrap：around / auto / none / notBeside 等。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap: Option<String>,
}

/// 页眉 / 页脚部件（office-worker `docx-header-footer.mjs`）：比页边距高时挤占正文区；每页照所在节的引用画出来。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterPart {
    /// header / footer。
    pub kind: String,
    /// 部件里的块（图文框段落不占高度，不在其中）；不可编辑、不进修订列表。
    pub blocks: Vec<DocxBlock>,
    /// 图文框；没有时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frames: Option<Vec<DocxHeaderFooterFrame>>,
    /// 部件自己的关系里引用到的图片（relationshipId 只在本部件内有效）；没有时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<DocxImage>>,
}

/// 文档用到的全部页眉 / 页脚部件；一个都没有时 inspect 不输出。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterSet {
    pub parts: Vec<DocxHeaderFooterPart>,
    /// settings.xml 的 w:evenAndOddHeaders：偶数页用 even 那一套。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even_and_odd: Option<bool>,
}

/// 一节在各类页上用哪个部件（`DocxHeaderFooterSet::parts` 的序号；已按「沿用上一节」结算）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxHeaderFooterRefs {
    /// w:type="default"。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub even: Option<i32>,
}

/// 一节的页眉 / 页脚设置（w:pgMar 的 header / footer、w:titlePg、w:pgNumType/@w:start）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxSectionHeaderFooter {
    /// 页眉顶到纸张上沿的距离（twips）。
    pub header_twips: i32,
    /// 页脚底到纸张下沿的距离（twips）。
    pub footer_twips: i32,
    /// 首页不同。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_page: Option<bool>,
    /// 本节页码从几开始（奇偶页按页码算）；没写 = 接着上一节。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_start: Option<i32>,
    /// w:pgNumType/@w:fmt 原值（decimal / upperRoman / numberInDash …）；没写时缺省（阿拉伯数字）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_number_format: Option<String>,
    /// 上 / 下边距写成负数：正文区固定，不被页眉 / 页脚挤占。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_fixed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom_fixed: Option<bool>,
    #[serde(default)]
    pub header: DocxHeaderFooterRefs,
    #[serde(default)]
    pub footer: DocxHeaderFooterRefs,
}

#[cfg(test)]
#[path = "docx_layout_types_tests.rs"]
mod tests;
