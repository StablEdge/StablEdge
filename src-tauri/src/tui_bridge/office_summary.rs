//! `office.inspect` 的摘要：终端只显示概况，不回整份结构（版式、样式、字体度量对终端没用，体积也大）。

use serde_json::{json, Value};

use crate::commands::office_core::Inspected;
use crate::office_worker::pptx_types::PptxInspectResult;
use crate::office_worker::types::{DocxInspectResult, XlsxInspectResult};

/// 文字处理文档预览的段落数、演示文稿预览的页数和每页文字条数。
const PREVIEW_PARAGRAPHS: usize = 8;
const PREVIEW_SLIDES: usize = 10;
const PREVIEW_TEXTS_PER_SLIDE: usize = 3;
/// 预览里每段文字的字数上限（按字符截）。
const PREVIEW_CHARS: usize = 200;

/// 块的种类字段与取值（`DocxBlock` 按 `kind` 标签序列化）。
const BLOCK_KIND: &str = "kind";
const BLOCK_PARAGRAPH: &str = "paragraph";
const BLOCK_TABLE: &str = "table";
const BLOCK_TEXT: &str = "text";

pub(super) fn summarize(inspected: &Inspected) -> Value {
    match inspected {
        Inspected::Docx(result) => docx(result),
        Inspected::Xlsx(result) => xlsx(result),
        Inspected::Pptx(result) => pptx(result),
    }
}

/// 截到 [`PREVIEW_CHARS`] 个字符。
fn clip(text: &str) -> String {
    text.chars().take(PREVIEW_CHARS).collect()
}

fn is_kind(block: &Value, kind: &str) -> bool {
    block[BLOCK_KIND].as_str() == Some(kind)
}

fn count_kind(blocks: &[Value], kind: &str) -> usize {
    blocks.iter().filter(|block| is_kind(block, kind)).count()
}

fn docx(result: &DocxInspectResult) -> Value {
    let blocks = serde_json::to_value(&result.blocks).unwrap_or_default();
    let blocks = blocks.as_array().map(Vec::as_slice).unwrap_or_default();
    let preview: Vec<String> = blocks
        .iter()
        .filter(|block| is_kind(block, BLOCK_PARAGRAPH))
        .filter_map(|block| block[BLOCK_TEXT].as_str())
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .take(PREVIEW_PARAGRAPHS)
        .map(clip)
        .collect();
    json!({
        "paragraphs": count_kind(blocks, BLOCK_PARAGRAPH),
        "tables": count_kind(blocks, BLOCK_TABLE),
        "images": result.images.len(),
        "comments": result.comments.as_ref().map_or(0, Vec::len),
        "preview": preview,
    })
}

fn xlsx(result: &XlsxInspectResult) -> Value {
    let sheets: Vec<Value> = result
        .sheets
        .iter()
        .map(|sheet| json!({ "name": sheet.name, "rows": sheet.rows, "cols": sheet.cols }))
        .collect();
    json!({ "sheets": sheets })
}

fn pptx(result: &PptxInspectResult) -> Value {
    let preview: Vec<Value> = result
        .slides
        .iter()
        .take(PREVIEW_SLIDES)
        .map(|slide| {
            let texts: Vec<String> = slide
                .texts
                .iter()
                .map(|text| text.trim())
                .filter(|text| !text.is_empty())
                .take(PREVIEW_TEXTS_PER_SLIDE)
                .map(clip)
                .collect();
            json!({ "index": slide.index, "texts": texts })
        })
        .collect();
    json!({ "slides": result.slide_count, "preview": preview })
}
