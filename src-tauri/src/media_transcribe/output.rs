//! 识别结果怎么交回 Agent：正文短的直接回全文，长的写进文件只回预览；要了导出格式就按格式
//! 写文件并回路径。写文件失败从不丢结果：全文仍直接回给 Agent，并附原因。

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::codes;
use super::constants::{
    AUTO_SAVE_EXTENSION, INLINE_TEXT_LIMIT_CHARS, PREVIEW_CHARS, WARNING_SPEAKERS_PER_SEGMENT,
};
use super::error::JobError;
use super::export;
use super::job::JobOutcome;
use super::options::{ExportFormat, TranscribeOptions, Trim};
use super::render::{self, RenderMeta};

/// 一个导出成功的文件。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct ExportedFile {
    pub format: &'static str,
    pub path: String,
}

/// 一个没导出成的格式；正文和其他格式不受影响。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct ExportFailure {
    pub format: &'static str,
    pub code: &'static str,
    pub message: String,
}

/// 网关成功响应。`text` 与 `saved_to` 至少有一个。
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct TranscribeResponse {
    pub success: bool,
    /// 旧参数 `output` 的回显（按 speakers / timestamps 推出），过渡期保留。
    pub output: &'static str,
    /// 说话人开关：`on` / `off`。
    pub diarization: &'static str,
    pub timestamps: bool,
    /// 原文件时长（秒）。
    pub duration_seconds: f64,
    pub segments: usize,
    pub chars: usize,
    /// 分了多段且带了说话人：说话人编号逐段独立，标签带段号。
    pub speakers_per_segment: bool,
    /// 出现过的说话人标签。
    pub speakers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trimmed: Option<Trim>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_to: Option<String>,
    /// 写正文文件失败时的原因；这时 `text` 带全文，结果不丢。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub save_error: Option<JobError>,
    pub exports: Vec<ExportedFile>,
    pub export_errors: Vec<ExportFailure>,
    pub warnings: Vec<&'static str>,
}

/// 交回时用到的上下文。
pub(crate) struct Delivery<'a> {
    pub options: &'a TranscribeOptions,
    pub source: &'a Path,
    /// 用户指定的 `save_to`（已过写入裁决；裁决失败时是错误）。
    pub save_to: Option<Result<PathBuf, JobError>>,
    /// 导出与超长自动保存的目录；没有可用落点时为 `None`。
    pub export_dir: Option<PathBuf>,
    /// 生成时间（本地时间 RFC 3339），写进 md / json。
    pub generated_at: &'a str,
}

/// 全文超过直接回传的上限，需要写文件。
pub(crate) fn exceeds_inline_limit(text: &str) -> bool {
    text.chars().nth(INLINE_TEXT_LIMIT_CHARS).is_some()
}

fn path_text(path: &Path) -> String {
    export::strip_verbatim(path).to_string_lossy().into_owned()
}

fn no_export_dir() -> JobError {
    JobError::new(
        codes::MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED,
        "没有可写的保存位置",
    )
}

pub(crate) async fn deliver(outcome: JobOutcome, delivery: Delivery<'_>) -> TranscribeResponse {
    let options = delivery.options;
    let text = render::inline(&outcome.transcript, options.timestamps);
    let source_name = delivery
        .source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let meta = RenderMeta {
        source_name: &source_name,
        media_duration_secs: outcome.duration_secs,
        trim: outcome.trim,
        language: options.language.as_deref(),
        speakers: options.speakers,
        timestamps: options.timestamps,
        speakers_per_segment: outcome.warnings.contains(&WARNING_SPEAKERS_PER_SEGMENT),
        generated_at: delivery.generated_at,
        warnings: &outcome.warnings,
    };
    let stem = export::file_stem(delivery.source, outcome.trim);
    let dir = delivery.export_dir.as_deref();
    let mut response = base(options, &outcome, &text);
    for &format in &options.formats {
        match write_export(format, &outcome, &meta, dir, &stem).await {
            Ok(path) => response.exports.push(ExportedFile {
                format: format.as_str(),
                path: path_text(&path),
            }),
            Err(error) => response.export_errors.push(ExportFailure {
                format: format.as_str(),
                code: error.code,
                message: error.message,
            }),
        }
    }
    let saved = match delivery.save_to {
        Some(Ok(path)) => Some(export::write_text(&path, &text).await.map(|()| path)),
        Some(Err(error)) => Some(Err(error)),
        None if exceeds_inline_limit(&text) => {
            Some(auto_save(&response, &outcome, &meta, dir, &stem).await)
        }
        None => None,
    };
    match saved {
        Some(Ok(path)) => {
            response.preview = Some(render::preview(&text, PREVIEW_CHARS).0.to_string());
            response.saved_to = Some(path_text(&path));
        }
        Some(Err(error)) => {
            response.save_error = Some(error);
            response.text = Some(text);
        }
        None => response.text = Some(text),
    }
    response
}

fn base(options: &TranscribeOptions, outcome: &JobOutcome, text: &str) -> TranscribeResponse {
    TranscribeResponse {
        success: true,
        output: options.output_label(),
        diarization: render::diarization_label(options.speakers),
        timestamps: options.timestamps,
        duration_seconds: outcome.duration_secs,
        segments: outcome.segment_count,
        chars: text.chars().count(),
        speakers_per_segment: outcome.warnings.contains(&WARNING_SPEAKERS_PER_SEGMENT),
        speakers: outcome.transcript.speakers.clone(),
        trimmed: outcome.trim,
        text: None,
        preview: None,
        saved_to: None,
        save_error: None,
        exports: Vec::new(),
        export_errors: Vec::new(),
        warnings: outcome.warnings.clone(),
    }
}

async fn write_export(
    format: ExportFormat,
    outcome: &JobOutcome,
    meta: &RenderMeta<'_>,
    dir: Option<&Path>,
    stem: &str,
) -> Result<PathBuf, JobError> {
    let content = render::export(format, &outcome.transcript, meta).ok_or_else(|| {
        JobError::new(
            codes::MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE,
            format!("识别结果缺少逐句时间，无法导出 {}", format.as_str()),
        )
    })?;
    let dir = dir.ok_or_else(no_export_dir)?;
    export::write_new(dir, stem, format.as_str(), &content).await
}

/// 超长正文的自动保存：已导出 txt（其次 md）就直接用它，否则另写一份 md。
async fn auto_save(
    response: &TranscribeResponse,
    outcome: &JobOutcome,
    meta: &RenderMeta<'_>,
    dir: Option<&Path>,
    stem: &str,
) -> Result<PathBuf, JobError> {
    let reuse = [ExportFormat::Txt, ExportFormat::Md]
        .into_iter()
        .find_map(|format| {
            response
                .exports
                .iter()
                .find(|file| file.format == format.as_str())
        });
    if let Some(file) = reuse {
        return Ok(PathBuf::from(&file.path));
    }
    let content = render::export(ExportFormat::Md, &outcome.transcript, meta).unwrap_or_default();
    let dir = dir.ok_or_else(no_export_dir)?;
    export::write_new(dir, stem, AUTO_SAVE_EXTENSION, &content).await
}

#[cfg(test)]
#[path = "output_tests.rs"]
mod tests;
