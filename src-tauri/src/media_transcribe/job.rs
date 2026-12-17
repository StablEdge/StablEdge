//! 一次转写任务的编排：能力检查 → 探测 → 定裁剪区间 → 计划 → 转码切段 → 逐段识别 → 合并。
//!
//! - 模式和模型只按能力声明选（[`super::select`]），不认任何具体名字；不支持时上传前就失败；
//! - 探测看整个文件（时长、音轨、静音），转码只转裁剪区间；各段起点 = 裁剪起点 + 段内起点；
//! - 段与段串行，任何一段失败整体失败；识别的重试由 `asr_client` 内部负责，这里不再叠加；
//! - 取消：ffmpeg 阶段直接丢掉进程 future（`kill_on_drop`），识别阶段交给 `asr_client`；
//!   临时目录随 [`JobDir`] 一起删除；
//! - 日志只记时长、段数、模式，不记路径、文件名或识别文字。

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::args;
use super::codes;
use super::constants::{
    ASR_DEFAULT_MODEL_TIMEOUT, ASR_WAIT_MARGIN, FFMPEG_TIMEOUT_BASE,
    FFMPEG_TIMEOUT_PER_MEDIA_SECOND, MAX_MEDIA_SECONDS, SILENCE_MAX_VOLUME_DB,
    WARNING_SPEAKERS_DROPPED, WARNING_TRIM_CLAMPED,
};
use super::error::JobError;
use super::ffmpeg::{self, FfmpegOutput};
use super::merge::{self, secs_to_ms, SegmentPart, SegmentResult, Transcript};
use super::options::{TranscribeOptions, Trim};
use super::plan::{self, ModelLimits, TranscodePlan};
use super::probe::MediaProbe;
use super::select::{self, Selection};
use super::workdir::{read_segment_list, sweep_stale, JobDir, SegmentFile};
use crate::asr_client::{
    AsrBody, AsrCancel, AsrCapability, AsrClient, AsrModelInfo, AsrResult, AsrSubmit, AsrTransport,
};

/// 一次转写要做什么。
#[derive(Clone, Debug)]
pub(crate) struct JobRequest {
    /// 已过工作区校验的源文件。
    pub source: PathBuf,
    pub options: TranscribeOptions,
}

/// 任务依赖的外部资源。
pub(crate) struct JobEnv<'a, T: AsrTransport> {
    pub client: &'a AsrClient<T>,
    pub ffmpeg: &'a Path,
    /// 任务临时目录的上级（生产里是系统临时目录）。
    pub temp_root: &'a Path,
    pub cancel: &'a AsrCancel,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct JobOutcome {
    pub transcript: Transcript,
    /// 原文件时长（不是裁剪后的长度）。
    pub duration_secs: f64,
    pub segment_count: usize,
    pub trim: Option<Trim>,
    /// 给 Agent 的提醒（`WARNING_*`）。
    pub warnings: Vec<&'static str>,
}

pub(crate) async fn run<T: AsrTransport>(
    env: &JobEnv<'_, T>,
    request: &JobRequest,
) -> Result<JobOutcome, JobError> {
    let capability = env
        .client
        .capability(false)
        .await
        .map_err(|error| JobError::from_asr(&error))?;
    let options = &request.options;
    let times = options.needs_times();
    let selection = select::select(&capability, options.speakers, times)?;
    let mut warnings = Vec::new();
    if selection.drops_speakers {
        warnings.push(WARNING_SPEAKERS_DROPPED);
    }
    sweep_stale(env.temp_root);
    let job_dir = JobDir::create(env.temp_root)
        .map_err(|_| JobError::new(codes::MEDIA_TRANSCRIBE_TEMP_FAILED, "无法创建转写临时目录"))?;
    let probe = probe_media(env, &request.source, job_dir.path()).await?;
    let duration_secs = probe.duration_secs.ok_or_else(JobError::unreadable)?;
    let (trim, clamped) = options.resolve_trim(duration_secs)?;
    if clamped {
        warnings.push(WARNING_TRIM_CLAMPED);
    }
    let span_secs = trim.map_or(duration_secs, Trim::seconds);
    let plan = plan::plan(
        span_secs,
        service_max_bytes(&capability),
        &limits_for(selection.model),
    )
    .map_err(JobError::from_plan)?;
    let segments = transcode(env, &request.source, job_dir.path(), &plan, trim, span_secs).await?;
    tracing::info!(
        target: "media_transcribe",
        mode = selection.mode.as_wire(),
        duration_secs,
        span_secs,
        segments = segments.len(),
        "media transcribe planned"
    );
    let trim_offset = trim.map_or(0.0, |trim| trim.start);
    let mut parts = Vec::with_capacity(segments.len());
    for segment in &segments {
        let result =
            transcribe_segment(env, &capability, &selection, options, &plan, segment).await?;
        parts.push(SegmentPart {
            offset_ms: secs_to_ms(trim_offset + segment.start_secs),
            result: SegmentResult::from_asr(result),
        });
    }
    let transcript = merge::merge(&parts, options.speakers, times);
    if transcript.cues.is_empty() {
        return Err(JobError::new(
            codes::MEDIA_TRANSCRIBE_NO_SPEECH,
            "没有识别出文字，音频里可能没有人声",
        ));
    }
    warnings.extend(transcript.warnings(parts.len()));
    Ok(JobOutcome {
        transcript,
        duration_secs,
        segment_count: parts.len(),
        trim,
        warnings,
    })
}

/// 能力声明里 `max_upload_bytes` 为 0 表示服务端没给总上限，只受模型约束。
fn service_max_bytes(capability: &AsrCapability) -> u64 {
    match capability.max_upload_bytes {
        0 => u64::MAX,
        bytes => bytes,
    }
}

fn limits_for(model: &AsrModelInfo) -> ModelLimits {
    ModelLimits {
        max_bytes: ModelLimits::bytes_from_megabytes(model.constraints.max_file_size_mb),
        max_duration_secs: model.constraints.max_duration_seconds,
        formats: model.constraints.formats.clone(),
    }
}

/// 单次 ffmpeg 的总时限：基数 + 媒体时长 × 系数。
fn ffmpeg_timeout(media_secs: f64) -> Duration {
    FFMPEG_TIMEOUT_BASE
        + Duration::from_secs_f64(media_secs.max(0.0) * FFMPEG_TIMEOUT_PER_MEDIA_SECOND)
}

async fn run_ffmpeg<T: AsrTransport>(
    env: &JobEnv<'_, T>,
    args: &[OsString],
    dir: &Path,
    total: Duration,
) -> Result<FfmpegOutput, JobError> {
    if env.cancel.is_cancelled() {
        return Err(JobError::cancelled());
    }
    tokio::select! {
        result = ffmpeg::run(env.ffmpeg, args, dir, total) => {
            result.map_err(|error| JobError::from_ffmpeg(&error))
        }
        _ = env.cancel.cancelled() => Err(JobError::cancelled()),
    }
}

/// 探测：没有任何流 → 读不了；有流没音轨 → 没有音轨；峰值低于阈值 → 没有声音（不提交识别）。
async fn probe_media<T: AsrTransport>(
    env: &JobEnv<'_, T>,
    source: &Path,
    dir: &Path,
) -> Result<MediaProbe, JobError> {
    let output = run_ffmpeg(
        env,
        &args::probe_args(source),
        dir,
        ffmpeg_timeout(MAX_MEDIA_SECONDS),
    )
    .await?;
    let probe = MediaProbe::parse(
        &output.stderr_head,
        &output.stderr_tail,
        output.last_out_time,
    );
    if !probe.has_streams {
        return Err(JobError::unreadable());
    }
    if !probe.has_audio {
        return Err(JobError::new(
            codes::MEDIA_TRANSCRIBE_NO_AUDIO,
            "这个文件里没有音轨",
        ));
    }
    if !output.success {
        return Err(JobError::unreadable());
    }
    if probe.is_silent(SILENCE_MAX_VOLUME_DB) {
        return Err(JobError::new(
            codes::MEDIA_TRANSCRIBE_NO_SPEECH,
            "音频几乎没有声音，没有提交识别",
        ));
    }
    Ok(probe)
}

async fn transcode<T: AsrTransport>(
    env: &JobEnv<'_, T>,
    source: &Path,
    dir: &Path,
    plan: &TranscodePlan,
    trim: Option<Trim>,
    duration_secs: f64,
) -> Result<Vec<SegmentFile>, JobError> {
    let failed = || JobError::new(codes::MEDIA_TRANSCRIBE_FFMPEG_FAILED, "音频转码失败");
    let args = args::transcode_args(source, dir, plan, trim);
    let output = run_ffmpeg(env, &args, dir, ffmpeg_timeout(duration_secs)).await?;
    if !output.success {
        return Err(failed());
    }
    let segments = read_segment_list(dir).map_err(|_| failed())?;
    if segments.is_empty() {
        return Err(failed());
    }
    Ok(segments)
}

async fn transcribe_segment<T: AsrTransport>(
    env: &JobEnv<'_, T>,
    capability: &AsrCapability,
    selection: &Selection<'_>,
    options: &TranscribeOptions,
    plan: &TranscodePlan,
    segment: &SegmentFile,
) -> Result<AsrResult, JobError> {
    let model = selection.model;
    if env.cancel.is_cancelled() {
        return Err(JobError::cancelled());
    }
    let bytes = tokio::fs::metadata(&segment.path)
        .await
        .map_err(|_| JobError::new(codes::MEDIA_TRANSCRIBE_FFMPEG_FAILED, "转码结果缺失"))?
        .len();
    if bytes > plan.max_segment_bytes {
        return Err(JobError::segment_too_large());
    }
    let extension = plan.format.extension();
    let seconds = segment.end_secs - segment.start_secs;
    capability
        .check_upload(Some(model), extension, bytes, Some(seconds))
        .map_err(|error| JobError::from_upload_check(&error))?;
    let submit = AsrSubmit {
        body: AsrBody::File(segment.path.clone()),
        // 只用来带扩展名；上传时客户端统一改名，本机文件名不出本机。
        filename: args::segment_file_name(plan, 0),
        mode: selection.mode,
        model: Some(model.model.clone()),
        language: options.language.clone(),
    };
    let wait = model
        .timeout_seconds
        .map_or(ASR_DEFAULT_MODEL_TIMEOUT, Duration::from_secs)
        + ASR_WAIT_MARGIN;
    env.client
        .transcribe(submit, wait, |_| {}, env.cancel)
        .await
        .map(|outcome| outcome.result)
        .map_err(|error| JobError::from_asr(&error))
}

#[cfg(test)]
#[path = "job_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "job_feature_tests.rs"]
mod feature_tests;
