//! 请求参数：说话人 / 时间戳开关、导出格式、裁剪区间、语言提示，以及过渡期的旧参数 `output`。
//!
//! 全是纯函数；不合法一律报 `MEDIA_TRANSCRIBE_INVALID_ARGUMENT`。裁剪区间要等探测出时长后才能
//! 最终确定（[`TrimRequest::resolve`]），起点超出时长报 `MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE`。

use serde::Serialize;
use serde_json::Value;

use super::codes;
use super::constants::{
    FORMAT_JSON, FORMAT_MD, FORMAT_SRT, FORMAT_TXT, FORMAT_VTT, LANGUAGE_MAX_CHARS,
    OUTPUT_SPEAKERS, OUTPUT_TEXT, OUTPUT_TIMESTAMPS,
};
use super::error::JobError;

const LANGUAGE_EXTRA_CHARS: [char; 2] = ['-', '_'];
const CLOCK_SEPARATOR: char = ':';
/// `hh:mm:ss` 最多三节；后两节不能到 60。
const CLOCK_MAX_PARTS: usize = 3;
const CLOCK_PART_LIMIT: f64 = 60.0;

/// 导出格式。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ExportFormat {
    Txt,
    Md,
    Srt,
    Vtt,
    Json,
}

impl ExportFormat {
    pub(crate) const ALL: [ExportFormat; 5] = [
        ExportFormat::Txt,
        ExportFormat::Md,
        ExportFormat::Srt,
        ExportFormat::Vtt,
        ExportFormat::Json,
    ];

    /// 名字即扩展名。
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Txt => FORMAT_TXT,
            Self::Md => FORMAT_MD,
            Self::Srt => FORMAT_SRT,
            Self::Vtt => FORMAT_VTT,
            Self::Json => FORMAT_JSON,
        }
    }

    fn parse(value: &str) -> Option<Self> {
        let value = value.trim().trim_start_matches('.');
        Self::ALL
            .into_iter()
            .find(|format| format.as_str().eq_ignore_ascii_case(value))
    }

    /// 这个格式本身要逐句时间。
    pub(crate) fn needs_times(self) -> bool {
        matches!(self, Self::Srt | Self::Vtt | Self::Json)
    }
}

/// 请求里的裁剪区间（秒，相对原文件）；两头都可以不给。
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct TrimRequest {
    pub start_secs: f64,
    pub end_secs: Option<f64>,
}

/// 探测时长后确定的裁剪区间（秒，相对原文件）。
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct Trim {
    pub start: f64,
    pub end: f64,
}

impl Trim {
    pub(crate) fn seconds(self) -> f64 {
        self.end - self.start
    }
}

impl TrimRequest {
    /// 按媒体时长定下区间：起点不能落在时长之外；终点超过时长时截到结尾（第二个值为真）。
    pub(crate) fn resolve(self, duration_secs: f64) -> Result<(Trim, bool), JobError> {
        if self.start_secs >= duration_secs {
            return Err(JobError::new(
                codes::MEDIA_TRANSCRIBE_TRIM_OUT_OF_RANGE,
                format!("start 超出了媒体时长（{duration_secs:.1} 秒）"),
            ));
        }
        let end = self.end_secs.unwrap_or(duration_secs);
        let clamped = end > duration_secs;
        let trim = Trim {
            start: self.start_secs,
            end: end.min(duration_secs),
        };
        Ok((trim, clamped))
    }
}

/// 解析好的请求参数。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TranscribeOptions {
    pub speakers: bool,
    pub timestamps: bool,
    pub formats: Vec<ExportFormat>,
    pub trim: Option<TrimRequest>,
    pub language: Option<String>,
}

impl TranscribeOptions {
    /// 要逐句时间：正文要时间戳，或导出格式本身要时间。
    pub(crate) fn needs_times(&self) -> bool {
        self.timestamps || self.formats.iter().any(|format| format.needs_times())
    }

    /// 没要裁剪时为 `None`；第二个值表示终点被截到了结尾。
    pub(crate) fn resolve_trim(
        &self,
        duration_secs: f64,
    ) -> Result<(Option<Trim>, bool), JobError> {
        match self.trim {
            Some(wanted) => wanted
                .resolve(duration_secs)
                .map(|(trim, clamped)| (Some(trim), clamped)),
            None => Ok((None, false)),
        }
    }

    /// 响应里回显的旧 `output` 值。
    pub(crate) fn output_label(&self) -> &'static str {
        if self.timestamps {
            OUTPUT_TIMESTAMPS
        } else if self.speakers {
            OUTPUT_SPEAKERS
        } else {
            OUTPUT_TEXT
        }
    }
}

/// 网关请求里与参数有关的原始字段。
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct RawOptions<'a> {
    pub speakers: Option<bool>,
    pub timestamps: Option<bool>,
    pub formats: &'a [String],
    pub start: Option<&'a Value>,
    pub end: Option<&'a Value>,
    pub output: Option<&'a str>,
    pub language: Option<&'a str>,
}

fn invalid(message: impl Into<String>) -> JobError {
    JobError::new(codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT, message)
}

pub(crate) fn parse(raw: RawOptions<'_>) -> Result<TranscribeOptions, JobError> {
    let (legacy_speakers, legacy_timestamps) = parse_legacy_output(raw.output)?;
    Ok(TranscribeOptions {
        speakers: raw.speakers.unwrap_or(false) || legacy_speakers,
        timestamps: raw.timestamps.unwrap_or(false) || legacy_timestamps,
        formats: parse_formats(raw.formats)?,
        trim: parse_trim(raw.start, raw.end)?,
        language: parse_language(raw.language)?,
    })
}

/// 旧参数 `output` → (要说话人, 要时间戳)。`timestamps` 不再自动带说话人。
fn parse_legacy_output(value: Option<&str>) -> Result<(bool, bool), JobError> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        None | Some(OUTPUT_TEXT) => Ok((false, false)),
        Some(OUTPUT_SPEAKERS) => Ok((true, false)),
        Some(OUTPUT_TIMESTAMPS) => Ok((false, true)),
        Some(_) => Err(invalid(format!(
            "output 只能是 {OUTPUT_TEXT}、{OUTPUT_SPEAKERS} 或 {OUTPUT_TIMESTAMPS}（已过时，请改用 speakers / timestamps）"
        ))),
    }
}

/// 导出格式：去重、保持顺序；不认识的名字报错。
fn parse_formats(values: &[String]) -> Result<Vec<ExportFormat>, JobError> {
    let mut formats = Vec::new();
    for value in values.iter().filter(|v| !v.trim().is_empty()) {
        let format = ExportFormat::parse(value).ok_or_else(|| {
            invalid(format!(
                "formats 只能是 {FORMAT_TXT}、{FORMAT_MD}、{FORMAT_SRT}、{FORMAT_VTT}、{FORMAT_JSON}"
            ))
        })?;
        if !formats.contains(&format) {
            formats.push(format);
        }
    }
    Ok(formats)
}

fn parse_trim(start: Option<&Value>, end: Option<&Value>) -> Result<Option<TrimRequest>, JobError> {
    let start_secs = parse_time("start", start)?;
    let end_secs = parse_time("end", end)?;
    if let (Some(start), Some(end)) = (start_secs, end_secs) {
        if end <= start {
            return Err(invalid("end 必须晚于 start"));
        }
    }
    let start_secs = start_secs.unwrap_or(0.0);
    if start_secs <= 0.0 && end_secs.is_none() {
        return Ok(None);
    }
    Ok(Some(TrimRequest {
        start_secs,
        end_secs,
    }))
}

/// 时间点：秒数（数字或数字字符串），或 `mm:ss`、`hh:mm:ss`（秒可带小数）；空串与 null 算没给。
pub(crate) fn parse_time(name: &str, value: Option<&Value>) -> Result<Option<f64>, JobError> {
    let bad = || {
        invalid(format!(
            "{name} 应是秒数或 hh:mm:ss，如 90、01:30、00:01:30.5"
        ))
    };
    let secs = match value {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Number(number)) => number.as_f64().ok_or_else(bad)?,
        Some(Value::String(text)) if text.trim().is_empty() => return Ok(None),
        Some(Value::String(text)) => parse_clock(text.trim()).ok_or_else(bad)?,
        Some(_) => return Err(bad()),
    };
    if secs.is_finite() && secs >= 0.0 {
        Ok(Some(secs))
    } else {
        Err(bad())
    }
}

fn parse_clock(text: &str) -> Option<f64> {
    let parts: Vec<&str> = text.split(CLOCK_SEPARATOR).collect();
    if parts.len() > CLOCK_MAX_PARTS {
        return None;
    }
    let mut total = 0.0;
    for (index, part) in parts.iter().enumerate() {
        let value: f64 = part.trim().parse().ok()?;
        let bounded = index == 0 || value < CLOCK_PART_LIMIT;
        if !value.is_finite() || value < 0.0 || !bounded {
            return None;
        }
        total = total * CLOCK_PART_LIMIT + value;
    }
    Some(total)
}

/// 语言提示：空按不指定；只收字母、数字和 `-` / `_`，长度有上限。
pub(crate) fn parse_language(value: Option<&str>) -> Result<Option<String>, JobError> {
    let Some(language) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let valid = language.chars().count() <= LANGUAGE_MAX_CHARS
        && language
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || LANGUAGE_EXTRA_CHARS.contains(&c));
    if valid {
        Ok(Some(language.to_string()))
    } else {
        Err(invalid("language 应是语言代码，如 zh、en、en-US"))
    }
}

#[cfg(test)]
#[path = "options_tests.rs"]
mod tests;
