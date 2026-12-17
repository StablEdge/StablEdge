//! `/secure/media/transcribe`：Agent 工具 `transcribe_media` 的宿主入口：
//! 参数校验 → 源文件按对话工作区裁决（越界 403，与读文件同一套）→ `save_to` 预先按写入裁决 →
//! [`run_job`]（总时限、请求断开即取消）→ 结果短的直接回、长的写文件回预览；导出格式写进对话工作目录的
//! `transcripts/`（不可用时退回对话私有的 `out/`）。音频与凭据都不经 sidecar，日志不记路径和文字。
//! 由 [`router`] 提供，经 `routes::local_ability_routers` 合进网关。

use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::Value;

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use crate::asr_client::{AsrCancel, AsrClient};
use crate::media_transcribe::codes;
use crate::media_transcribe::constants::JOB_TOTAL_TIMEOUT;
use crate::media_transcribe::error::JobError;
use crate::media_transcribe::export;
use crate::media_transcribe::ffmpeg::resolve_ffmpeg;
use crate::media_transcribe::job::{self, JobEnv, JobOutcome, JobRequest};
use crate::media_transcribe::options::{self, RawOptions, TranscribeOptions};
use crate::media_transcribe::output::{self, Delivery, TranscribeResponse};
use crate::security::error::SecurityError;
use crate::security::fs_guard::FileSecurityGuard;

/// sidecar `media_transcribe_constants.ROUTE_MEDIA_TRANSCRIBE`。
pub(crate) const ROUTE_MEDIA_TRANSCRIBE: &str = "/secure/media/transcribe";

pub(crate) fn router() -> Router<SecurityState> {
    Router::new().route(ROUTE_MEDIA_TRANSCRIBE, post(media_transcribe))
}

#[derive(Debug, Deserialize)]
pub(crate) struct MediaTranscribeRequest {
    pub thread_id: String,
    /// 工作区内的音视频文件（相对对话工作区或绝对路径）。
    pub path: String,
    /// 区分说话人，默认否。（`Option` 字段缺省即 `None`，不必再标 `serde(default)`。）
    pub speakers: Option<bool>,
    /// 正文带逐句时间戳，默认否。
    pub timestamps: Option<bool>,
    /// 导出格式：`txt` / `md` / `srt` / `vtt` / `json`。
    #[serde(default)]
    pub formats: Vec<String>,
    /// 裁剪起止：秒数或 `hh:mm:ss(.ms)` / `mm:ss`。
    pub start: Option<Value>,
    pub end: Option<Value>,
    /// 已过时（保留一个版本）：`text` / `speakers` / `timestamps`。
    pub output: Option<String>,
    /// 语言提示，如 `zh`、`en`；不给由识别服务自动判断。
    pub language: Option<String>,
    /// 把全文写到这里（覆盖已有文件）；不能和 `formats` 同时给。不给时只有超长才自动保存。
    pub save_to: Option<String>,
}

/// 失败分两类：越界等安全裁决沿用网关统一的错误体与状态；其余用本模块的错误码。
#[derive(Debug)]
pub(crate) enum Failure {
    Security(SecurityError),
    Job(JobError),
}

impl From<SecurityError> for Failure {
    fn from(error: SecurityError) -> Self {
        Self::Security(error)
    }
}

impl From<JobError> for Failure {
    fn from(error: JobError) -> Self {
        Self::Job(error)
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        match self {
            Self::Security(error) => error.into_response(),
            Self::Job(error) => {
                tracing::warn!(
                    target: "media_transcribe",
                    code = error.code,
                    asr_code = ?error.asr_code,
                    "media transcribe failed"
                );
                (error.status(), Json(error.body())).into_response()
            }
        }
    }
}

async fn media_transcribe(
    State(state): State<SecurityState>,
    Json(req): Json<MediaTranscribeRequest>,
) -> Response {
    match transcribe(&state, req).await {
        Ok(response) => Json(response).into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn transcribe(
    state: &SecurityState,
    req: MediaTranscribeRequest,
) -> Result<TranscribeResponse, Failure> {
    let checked = check_request(state, &req).await?;
    let (source, options) = (checked.source.clone(), checked.options.clone());
    let outcome = run_job(&state.resource_dir, source, options).await?;
    let export_dir = match checked.save_to {
        Some(_) => None,
        None => {
            let guard = state.fs_guard.read().await;
            let conversations = state.conversations_dir();
            export::export_dir_for_thread(&guard, req.thread_id.trim(), &conversations)
        }
    };
    let generated_at = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
    let delivery = Delivery {
        options: &checked.options,
        source: &checked.source,
        save_to: checked.save_to.clone().map(Ok),
        export_dir,
        generated_at: &generated_at,
    };
    Ok(output::deliver(outcome, delivery).await)
}

/// 跑一次转写（网关和终端桥共用）：随包 ffmpeg 与转写客户端就绪 → 后台任务跑 [`job::run`]
/// （总时限 [`JOB_TOTAL_TIMEOUT`]，调用方的 future 被丢弃即取消）。
pub(crate) async fn run_job(
    resource_dir: &Path,
    source: PathBuf,
    options: TranscribeOptions,
) -> Result<JobOutcome, JobError> {
    let ffmpeg = resolve_ffmpeg(resource_dir).ok_or_else(JobError::ffmpeg_missing)?;
    let client = AsrClient::from_host()
        .await
        .map_err(|error| JobError::from_asr(&error))?
        .with_usage_source(crate::asr_client::constants::USAGE_SOURCE_MEDIA_TRANSCRIBE);
    let request = JobRequest { source, options };
    let cancel = AsrCancel::default();
    let job_cancel = cancel.clone();
    let job = async move {
        let env = JobEnv {
            client: &client,
            ffmpeg: &ffmpeg,
            temp_root: &std::env::temp_dir(),
            cancel: &job_cancel,
        };
        job::run(&env, &request).await
    };
    supervise(job, cancel, JOB_TOTAL_TIMEOUT).await
}

/// 校验过的请求。
#[derive(Debug)]
struct Checked {
    options: TranscribeOptions,
    source: PathBuf,
    save_to: Option<PathBuf>,
}

fn invalid(message: &str) -> Failure {
    JobError::new(codes::MEDIA_TRANSCRIBE_INVALID_ARGUMENT, message).into()
}

async fn check_request(
    state: &SecurityState,
    req: &MediaTranscribeRequest,
) -> Result<Checked, Failure> {
    let thread_id = req.thread_id.trim();
    if thread_id.is_empty() {
        return Err(invalid("缺少 thread_id"));
    }
    let raw_source = req.path.trim();
    if raw_source.is_empty() {
        return Err(invalid("path 不能为空"));
    }
    let options = options::parse(RawOptions {
        speakers: req.speakers,
        timestamps: req.timestamps,
        formats: &req.formats,
        start: req.start.as_ref(),
        end: req.end.as_ref(),
        output: req.output.as_deref(),
        language: req.language.as_deref(),
    })?;
    let raw_save_to = req
        .save_to
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if raw_save_to.is_some() && !options.formats.is_empty() {
        return Err(invalid("save_to 和 formats 不能同时给"));
    }
    let source_path = resolve_path_with_thread(state, raw_source, Some(thread_id)).await?;
    let save_path = match raw_save_to {
        Some(raw) => Some(resolve_path_with_thread(state, raw, Some(thread_id)).await?),
        None => None,
    };
    let guard = state.fs_guard.read().await;
    let source = validate_source(&guard, &source_path, thread_id)?;
    let save_to = save_path
        .map(|path| validate_save_to(&guard, &path, thread_id, &source))
        .transpose()?;
    Ok(Checked {
        options,
        source,
        save_to,
    })
}

/// 源文件：先过工作区裁决（越界、私有目录 → 403），再要求是已存在的普通文件。
pub(crate) fn validate_source(
    guard: &FileSecurityGuard,
    effective_path: &str,
    thread_id: &str,
) -> Result<PathBuf, Failure> {
    let resolved = guard.validate_path_for_thread(effective_path, Some(thread_id))?;
    match std::fs::metadata(&resolved) {
        Ok(meta) if meta.is_file() => Ok(resolved),
        Ok(_) => Err(JobError::new(
            codes::MEDIA_TRANSCRIBE_NOT_A_FILE,
            "只能转写单个文件，不能是文件夹",
        )
        .into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(JobError::new(codes::MEDIA_TRANSCRIBE_FILE_NOT_FOUND, "文件不存在").into())
        }
        Err(_) => Err(JobError::new(codes::MEDIA_TRANSCRIBE_UNREADABLE, "无法读取这个文件").into()),
    }
}

/// `save_to`：开工前就按写入裁决（越界、只读区域 → 403），免得识别完才发现写不进去；
/// 不能是源文件本身，也不能是文件夹。
pub(crate) fn validate_save_to(
    guard: &FileSecurityGuard,
    effective_path: &str,
    thread_id: &str,
    source: &Path,
) -> Result<PathBuf, Failure> {
    let resolved = guard.validate_write_target(effective_path, Some(thread_id))?;
    if same_file(&resolved, source) {
        return Err(invalid("save_to 不能是源文件本身"));
    }
    if resolved.is_dir() {
        return Err(invalid("save_to 应是文件路径，不能是文件夹"));
    }
    Ok(resolved)
}

/// 是否指同一个文件。写入裁决回的路径可能带 `\\?\` 前缀、盘符大小写也可能不同，直接比字面会
/// 漏掉；两边都存在时比真实路径，任一边不存在就不可能是同一个已存在的源文件，按字面比。
fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// 请求结束（含 sidecar 断开、本轮被停止）时通知后台任务停下。
struct CancelOnDrop(AsrCancel);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

/// 在后台任务里跑转写：请求被丢弃时取消（任务自己收尾：结束 ffmpeg、取消排队、删临时目录），
/// 超过总时限也取消并报超时。
pub(crate) async fn supervise<F>(
    job: F,
    cancel: AsrCancel,
    total: Duration,
) -> Result<JobOutcome, JobError>
where
    F: Future<Output = Result<JobOutcome, JobError>> + Send + 'static,
{
    let _cancel_on_drop = CancelOnDrop(cancel.clone());
    match tokio::time::timeout(total, tokio::spawn(job)).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(JobError::internal("转写任务异常退出")),
        Err(_) => {
            cancel.cancel();
            Err(JobError::timed_out())
        }
    }
}

#[cfg(test)]
#[path = "media_transcribe_tests.rs"]
mod tests;
