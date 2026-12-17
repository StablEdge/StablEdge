//! DOCX inspect 模型里的字符样式与段落样式（run / 段落各一份）。
//! 从 `types.rs` 拆出（单文件行数上限），由 `types.rs` 再导出；字段形状与 office-worker 输出一致（camelCase）。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::docx_layout_types::{DocxParagraphBorders, DocxTabStop};

/// 单个字体的 sfnt 度量（head/hhea/OS2），单位为字体设计单位。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxFontMetrics {
    pub units_per_em: i32,
    pub hhea_ascent: i32,
    pub hhea_descent: i32,
    pub line_gap: i32,
    pub win_ascent: i32,
    pub win_descent: i32,
    /// name 表中含 CJK 本地化名 → 视作东亚字体（行高按东亚规则计算）。
    pub has_cjk_name: bool,
    /// 同族是否装有粗体字面（OS/2 fsSelection BOLD 或 head.macStyle bold）；缺字体度量表来源时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_bold_face: Option<bool>,
    /// 缺字体、度量取自回退字体时：有字的纯西文行改按这款字体的度量排行高——西文字实际由它来画
    /// （WPS 实测 bb3 / bb4：缺失字体的纯西文行按西文回退字体的行高，汉字行与空段仍按东亚回退字体）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub western_line_font: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRunStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    /// 主字体：东亚字体优先（决定 CJK 字形与行高度量）。
    #[serde(default)]
    pub font_family: Option<String>,
    /// 西文字体（w:rFonts ascii/hAnsi）：渲染层按字符脚本给西文段落用。
    #[serde(default)]
    pub latin_font_family: Option<String>,
    pub color: String,
    pub size_half_pt: Option<i32>,
    /// 下划线类型（w:u w:val）：single / double / thick / dotted / dash / wave / words …；无下划线时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline_style: Option<String>,
    /// 下划线颜色（十六进制，不带 #）；缺省 = 跟随文字颜色。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline_color: Option<String>,
    /// w:rFonts hAnsi 与 ascii 不同时才有：非 ASCII 的西文字符用它。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_ansi_font_family: Option<String>,
    /// 复杂文种字体（w:rFonts cs）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cs_font_family: Option<String>,
    /// w:rFonts w:hint（eastAsia 时歧义字符改用东亚字体）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_hint: Option<String>,
    /// w:spacing（twips，可为负）：字符间距；未写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character_spacing_twips: Option<i32>,
    /// w:w（百分数）：字符缩放；未写时缺省（= 100）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character_scale: Option<i32>,
    /// w:kern（半磅）：字号不小于该值时对西文字距调整；未写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kern_half_pt: Option<i32>,
    /// w:lang/@w:eastAsia（沿样式链继承）：WPS 只在东亚语言下做行尾标点悬挂。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lang_east_asia: Option<String>,
    /// 字符属性里的 w:snapToGrid：只在显式写 0 时有（false）= 这些字不按字符网格加宽；行网格不归它管。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snap_to_grid: Option<bool>,
    /// w:vertAlign（沿样式链继承）：superscript / subscript；写 baseline 或没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vert_align: Option<String>,
}

/// run 的注音（w:ruby，日文假名 / 拼音注在字上方）：run 的 text 只是被注的字（w:rubyBase），
/// 注音字不进正文，由版面层缩小后画在被注字上方（office-worker `docx-ruby.mjs`）。
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxRunRuby {
    /// 注音文字（w:rt 里各 run 的文字拼起来）。
    pub text: String,
    /// 注音文字的字符格式（w:rt 里第一个 run 按样式链结算；没写字号时取 w:hps）。
    pub style: DocxRunStyle,
    /// w:hpsRaise（半磅）：注音基线高出被注字基线多少；没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raise_half_pt: Option<i32>,
    /// w:rubyAlign：center / distributeLetter / distributeSpace / left / right / rightVertical；没写时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
}

/// 正文段落的图文框定位（w:pPr/w:framePr）。属性是文件原值（长度为 twips），没写的缺省；
/// 缺省值由版面层按 WPS 实测结算。
#[derive(Debug, Clone, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphFrame {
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
    /// w:hSpace / w:vSpace：与四周正文的距离。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_space_twips: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_space_twips: Option<i32>,
    /// w:wrap：around / auto / none / notBeside / through / tight。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap: Option<String>,
    /// w:dropCap：drop / margin（首字下沉）；不是时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_cap: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DocxParagraphStyle {
    pub align: String,
    #[serde(default)]
    pub margin_top_twips: Option<i32>,
    #[serde(default)]
    pub margin_bottom_twips: Option<i32>,
    #[serde(default)]
    pub line_twips: Option<i32>,
    #[serde(default)]
    pub line_rule: Option<String>,
    #[serde(default)]
    pub left_indent_twips: Option<i32>,
    #[serde(default)]
    pub right_indent_twips: Option<i32>,
    #[serde(default)]
    pub first_line_indent_twips: Option<i32>,
    /// 字符单位缩进（1/100 字符），优先于 twips 值，随段落字号缩放。
    #[serde(default)]
    pub left_indent_chars: Option<i32>,
    #[serde(default)]
    pub right_indent_chars: Option<i32>,
    #[serde(default)]
    pub first_line_indent_chars: Option<i32>,
    /// 悬挂缩进（首行相对其余行左移），与 firstLine 互斥且优先。
    #[serde(default)]
    pub hanging_indent_twips: Option<i32>,
    #[serde(default)]
    pub hanging_indent_chars: Option<i32>,
    /// 分页控制：显式分页/段前分页/与下段同页/段中不分页/对齐网格。null=未指定（继承缺省）。
    #[serde(default)]
    pub page_break_before: Option<bool>,
    #[serde(default)]
    pub page_break_after: Option<bool>,
    /// 分页符写在本段文字之前（行内 w:br type="page"，同时置 page_break_before）：分页符前的空行留在
    /// 当前页，所以本段排到页首时那个空行独占一页（WPS 实测 tdf154478）。段落属性的段前分页没有这一行。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leading_page_break: Option<bool>,
    #[serde(default)]
    pub keep_next: Option<bool>,
    #[serde(default)]
    pub keep_lines: Option<bool>,
    #[serde(default)]
    pub snap_to_grid: Option<bool>,
    /// 孤行控制（缺省 true）：段落跨页时页首/页尾至少保留 2 行。
    #[serde(default)]
    pub widow_control: Option<bool>,
    /// 正文里的图文框（w:framePr）：段落按定位属性画，不占流的位置；连着的、frame 相同的段是同一个框。
    /// 没有时缺省（页眉页脚的图文框另见 DocxHeaderFooterFrame）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<DocxParagraphFrame>,
    /// 断行开关（含样式链显式写了才有；缺省 = Word 默认开）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overflow_punct: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kinsoku: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(rename = "autoSpaceDE")]
    pub auto_space_de: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(rename = "autoSpaceDN")]
    pub auto_space_dn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adjust_right_ind: Option<bool>,
    /// 西文按词断行（w:wordWrap）；写了 0 时 WPS 把段末行尾空格算进行宽，右对齐 / 居中跟着左移。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub word_wrap: Option<bool>,
    /// 自定义制表位（已按样式链合并并去掉 clear）；没有时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tabs: Option<Vec<DocxTabStop>>,
    /// 段落边框（已按相邻段结算成要画的线）；没有边框时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub borders: Option<DocxParagraphBorders>,
    /// 段落底纹（w:pPr/w:shd 的填充色，十六进制不带 #，沿样式链继承）；没有底纹时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shading_color: Option<String>,
    /// 排在页首且保留段前时用的段前（已减去前一段的段后）；与 marginTopTwips 相同时缺省。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_top_before_twips: Option<i32>,
    /// 段落样式 id：只在页眉 / 页脚的 STYLEREF 域引用了这个样式时输出（版面层按它找每页的标题段）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_id: Option<String>,
}
