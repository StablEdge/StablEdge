//! 转码计划：按模型声明的约束选上传格式、算分段时长（纯函数，不碰进程和网络）。
//!
//! 约束全部来自识别服务的能力声明（`max_upload_bytes` 与模型的 `constraints`），这里不认任何
//! 具体模型或供应商：字段缺失就表示不限，只受服务总上限约束。

use super::constants::{
    BYTES_PER_MEGABYTE, DEFAULT_MAX_SEGMENT_SECONDS, MAX_MEDIA_SECONDS, MIN_SEGMENT_SECONDS,
    OPUS_APPLICATION, OPUS_BITRATE, OPUS_BYTES_PER_SECOND, OPUS_VBR_MODE, PCM_BYTES_PER_SECOND,
    SEGMENT_BYTES_SAFETY_RATIO, SEGMENT_SECONDS_SAFETY_RATIO, SEGMENT_TAIL_SLACK_SECS,
};

/// 宿主能产出的上传格式，按 [`UploadFormat::PREFERENCE`] 的顺序优先。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum UploadFormat {
    Opus,
    Flac,
    Wav,
}

const OPUS_CODEC_ARGS: &[&str] = &[
    "-c:a",
    "libopus",
    "-b:a",
    OPUS_BITRATE,
    "-vbr",
    OPUS_VBR_MODE,
    "-application",
    OPUS_APPLICATION,
];
const FLAC_CODEC_ARGS: &[&str] = &["-c:a", "flac"];
const WAV_CODEC_ARGS: &[&str] = &["-c:a", "pcm_s16le"];

impl UploadFormat {
    /// 体积从小到大：opus 约是 flac 的五分之一。
    pub(crate) const PREFERENCE: [UploadFormat; 3] =
        [UploadFormat::Opus, UploadFormat::Flac, UploadFormat::Wav];

    /// 文件扩展名；识别服务按扩展名判断格式，也和能力声明里 `formats` 的写法一致。
    pub(crate) fn extension(self) -> &'static str {
        match self {
            UploadFormat::Opus => "opus",
            UploadFormat::Flac => "flac",
            UploadFormat::Wav => "wav",
        }
    }

    /// ffmpeg 的 muxer 名（分段时传给 `-segment_format`）。
    pub(crate) fn muxer(self) -> &'static str {
        self.extension()
    }

    pub(crate) fn codec_args(self) -> &'static [&'static str] {
        match self {
            UploadFormat::Opus => OPUS_CODEC_ARGS,
            UploadFormat::Flac => FLAC_CODEC_ARGS,
            UploadFormat::Wav => WAV_CODEC_ARGS,
        }
    }

    /// 估算用的每秒字节数（偏大估）。
    pub(crate) fn bytes_per_second(self) -> f64 {
        match self {
            UploadFormat::Opus => OPUS_BYTES_PER_SECOND,
            UploadFormat::Flac | UploadFormat::Wav => PCM_BYTES_PER_SECOND,
        }
    }
}

/// 一个模型的约束；全是 `None` 表示只受服务总上限约束。
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ModelLimits {
    pub max_bytes: Option<u64>,
    pub max_duration_secs: Option<f64>,
    pub formats: Option<Vec<String>>,
}

impl ModelLimits {
    /// 由能力声明的 `max_file_size_mb` 换算字节上限。
    pub(crate) fn bytes_from_megabytes(megabytes: Option<f64>) -> Option<u64> {
        megabytes
            .filter(|mb| mb.is_finite() && *mb > 0.0)
            .map(|mb| (mb * BYTES_PER_MEGABYTE) as u64)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TranscodePlan {
    pub format: UploadFormat,
    /// 传给分段器的段长（秒），已含 [`SEGMENT_TAIL_SLACK_SECS`]；整段放得下时是总时长加余量，
    /// 只有一段。
    pub segment_seconds: f64,
    pub segment_count: usize,
    /// 每段转码后的字节上限，转码后逐段核对。
    pub max_segment_bytes: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum PlanError {
    /// 模型声明的格式里没有宿主能产出的。
    FormatUnsupported,
    /// 超过单次转写的时长上限。
    TooLong { max_seconds: f64 },
    /// 时长不是有效的正数。
    InvalidDuration,
}

/// 选格式：模型没声明格式时用首选格式，否则按 [`UploadFormat::PREFERENCE`] 取第一个被支持的。
pub(crate) fn choose_format(formats: Option<&[String]>) -> Option<UploadFormat> {
    let Some(formats) = formats.filter(|list| !list.is_empty()) else {
        return Some(UploadFormat::PREFERENCE[0]);
    };
    UploadFormat::PREFERENCE.into_iter().find(|format| {
        formats
            .iter()
            .any(|declared| declared.trim().eq_ignore_ascii_case(format.extension()))
    })
}

/// 算出转码计划。`service_max_bytes` 是能力声明的 `max_upload_bytes`。
pub(crate) fn plan(
    duration_secs: f64,
    service_max_bytes: u64,
    limits: &ModelLimits,
) -> Result<TranscodePlan, PlanError> {
    if !duration_secs.is_finite() || duration_secs <= 0.0 {
        return Err(PlanError::InvalidDuration);
    }
    if duration_secs > MAX_MEDIA_SECONDS {
        return Err(PlanError::TooLong {
            max_seconds: MAX_MEDIA_SECONDS,
        });
    }
    let format = choose_format(limits.formats.as_deref()).ok_or(PlanError::FormatUnsupported)?;
    let max_segment_bytes = limits
        .max_bytes
        .map_or(service_max_bytes, |model| model.min(service_max_bytes));
    let by_bytes =
        max_segment_bytes as f64 * SEGMENT_BYTES_SAFETY_RATIO / format.bytes_per_second();
    let by_duration = limits
        .max_duration_secs
        .filter(|secs| secs.is_finite() && *secs > 0.0)
        .map_or(DEFAULT_MAX_SEGMENT_SECONDS, |secs| {
            (secs * SEGMENT_SECONDS_SAFETY_RATIO).min(DEFAULT_MAX_SEGMENT_SECONDS)
        });
    let limit = by_bytes.min(by_duration).max(MIN_SEGMENT_SECONDS);
    if duration_secs <= limit {
        return Ok(TranscodePlan {
            format,
            segment_seconds: duration_secs + SEGMENT_TAIL_SLACK_SECS,
            segment_count: 1,
            max_segment_bytes,
        });
    }
    // 均分，免得最后一段只剩几秒；每段再多留一点，免得编码器补的尾巴另成一个几毫秒的段。
    // 加上余量超过段长上限时多切一段；但最短段长优先：多切会短于下限时不多切，只超出余量那
    // 1 秒（上限不小于下限 60 秒，1 秒在上面的字节和时长安全比例以内）。
    let mut segment_count = (duration_secs / limit).ceil() as usize;
    let over_limit = duration_secs / segment_count as f64 + SEGMENT_TAIL_SLACK_SECS > limit;
    let extra_keeps_minimum =
        duration_secs / (segment_count + 1) as f64 + SEGMENT_TAIL_SLACK_SECS >= MIN_SEGMENT_SECONDS;
    if over_limit && extra_keeps_minimum {
        segment_count += 1;
    }
    let segment_seconds = duration_secs / segment_count as f64 + SEGMENT_TAIL_SLACK_SECS;
    Ok(TranscodePlan {
        format,
        segment_seconds,
        segment_count,
        max_segment_bytes,
    })
}

#[cfg(test)]
mod tests;
