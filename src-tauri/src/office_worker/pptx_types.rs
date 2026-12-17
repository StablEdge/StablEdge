//! PPTX 的 worker 请求 / 结果类型与 inspect 形状结构（office-worker `pptx.inspect` 的 `slides[].shapes`）。
//! id 口径与前端 PPT 模型一致，Agent 用它们拼 ChangeSet：
//! 文本框段落 `<shape_id>-p<n>`，表格段落 `<shape_id>-r<行>c<列>-p<n>`，run `<paragraph_id>-r<n>`。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::types::OfficeChangeSet;
// 批注类型（含 OfficeOp::Pptx*Comment 的参数）经 types.rs 的 `pub use pptx_types::*` 一并导出。
pub use super::pptx_comment_types::*;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxApplyChangeSetParams {
    pub pptx_base64: String,
    pub change_set: OfficeChangeSet,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxApplyChangeSetResult {
    pub pptx_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "snake_case")]
pub struct PptxCreateBlankParams {
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxCreateBlankResult {
    pub pptx_base64: String,
    pub mime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxInspectParams {
    pub pptx_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxInspectResult {
    pub slide_count: usize,
    /// 文件里批注的格式：`none` / `legacy` / `modern` / `mixed`；旧 worker 没有此字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment_format: Option<String>,
    pub slides: Vec<PptxInspectSlide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxInspectSlide {
    pub index: usize,
    pub part_name: String,
    pub texts: Vec<String>,
    /// 带 shape_id / paragraph_id / run_id 的形状结构，Agent 按 id 拼 ChangeSet。
    #[serde(default)]
    pub shapes: Vec<PptxInspectShape>,
    /// 本页批注与回复（见 pptx_comment_types.rs）。Option 才是 TS 可选字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comments: Option<Vec<PptxComment>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxInspectShape {
    pub shape_id: String,
    #[serde(default)]
    pub name: String,
    /// `text`（p:sp 文本框）或 `table`（p:graphicFrame 表格）。
    pub kind: String,
    pub paragraphs: Vec<PptxInspectParagraph>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxInspectParagraph {
    pub paragraph_id: String,
    pub text: String,
    pub runs: Vec<PptxInspectRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct PptxInspectRun {
    pub run_id: String,
    pub text: String,
}

#[cfg(test)]
mod tests {
    use super::super::types::PptxInspectResult;

    #[test]
    fn inspect_result_keeps_shape_ids_from_worker() {
        let raw = r#"{"slide_count":1,"slides":[{"index":0,"part_name":"ppt/slides/slide1.xml","texts":["Hi"],
            "shapes":[{"shape_id":"2","name":"Title","kind":"text","paragraphs":[{"paragraph_id":"2-p0","text":"Hi",
            "runs":[{"run_id":"2-p0-r1","text":"Hi"}]}]}]}]}"#;
        let parsed: PptxInspectResult = serde_json::from_str(raw).expect("parse inspect");
        let shape = &parsed.slides[0].shapes[0];
        assert_eq!(shape.shape_id, "2");
        assert_eq!(shape.paragraphs[0].paragraph_id, "2-p0");
        assert_eq!(shape.paragraphs[0].runs[0].run_id, "2-p0-r1");
    }

    #[test]
    fn inspect_result_from_old_worker_defaults_to_no_shapes() {
        let raw = r#"{"slide_count":1,"slides":[{"index":0,"part_name":"p","texts":[]}]}"#;
        let parsed: PptxInspectResult = serde_json::from_str(raw).expect("parse legacy inspect");
        assert!(parsed.slides[0].shapes.is_empty());
    }
}
