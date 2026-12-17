//! 媒体（支2b，终端命令 `/media`）：另存媒体副本、转写音视频。
//!
//! 业务全部复用：另存走图形版媒体查看器同一份主体（`commands::media::save_copy`），转写走 Agent 工具
//! `transcribe_media` 的网关同一条链（参数解析 `media_transcribe::options`、源文件裁决 `validate_source`、
//! 后台任务 `run_job`、交回 `output::deliver`）。终端的 `App::call` 是同步等应答的，转写要几分钟，所以
//! 校验通过就先回 `{job_id}`，结果推 `media.transcribe_progress`（[`names::events`]）。
//! 线上常量在 [`names`]（`protocol_media.rs`）。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use super::connection::Connection;
use super::manage::{bad_param, host_error, to_json, write_guard};
use super::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use crate::commands::media::codes::{MEDIA_SAVE_SOURCE_DENIED, OP_SAVE_COPY};
use crate::commands::media::{paths, save_copy};
use crate::media_transcribe::error::JobError;
use crate::media_transcribe::export;
use crate::media_transcribe::job::JobOutcome;
use crate::media_transcribe::options::{self, RawOptions, TranscribeOptions};
use crate::media_transcribe::output::{self, Delivery};
use crate::security::server::routes::media_transcribe::{run_job, validate_source, Failure};
use crate::state::AppState;

#[path = "protocol_media.rs"]
mod names;
use names::{events, methods};

const PARAM_SRC: &str = "src";
const PARAM_DEST: &str = "dest";
const PARAM_THREAD_ID: &str = "thread_id";
const PARAM_PATH: &str = "path";
const PARAM_START: &str = "start";
const PARAM_END: &str = "end";
const PARAM_SPEAKERS: &str = "speakers";
const PARAM_TIMESTAMPS: &str = "timestamps";
const PARAM_FORMATS: &str = "formats";
const PARAM_LANGUAGE: &str = "language";

/// 推送里的阶段名。
const STAGE_DONE: &str = "done";
const STAGE_FAILED: &str = "failed";
/// 任务 id 的前缀（同一宿主进程内递增）。
const JOB_ID_PREFIX: &str = "transcribe-";
static JOB_SEQ: AtomicU64 = AtomicU64::new(1);

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    matches!(method, methods::MEDIA_SAVE_COPY | methods::MEDIA_TRANSCRIBE)
}

/// 本模块报给 `hello.host.capabilities` 的能力串。
pub(super) fn capabilities() -> [&'static str; 1] {
    names::CAPABILITIES
}

pub(super) async fn dispatch(conn: &Arc<Connection>, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::MEDIA_SAVE_COPY => save_copy_to(params).await,
        _ => transcribe(conn, params).await,
    }
}

async fn save_copy_to(params: &Value) -> BridgeResult {
    let src = required_str(params, PARAM_SRC)?;
    let dest = required_str(params, PARAM_DEST)?;
    let state = crate::host::app_state();
    let _scope_guard = write_guard(state, OP_SAVE_COPY).await?;
    let protected = paths::app_protected_roots(&state.user_root());
    let guard = state.fs_guard.read().await;
    let path = save_copy::save_copy(&guard, src, dest, &protected)
        .await
        .map_err(host_error)?;
    Ok(json!({ "path": path }))
}

/// 校验过的转写参数。
struct Request {
    thread_id: String,
    path: String,
    options: TranscribeOptions,
}

/// 转写失败 → 桥错误：码和说明原样（同网关错误体），另带 `retryable`，识别阶段失败时带 `asr_code`。
fn job_error(error: &JobError) -> BridgeError {
    let bridged = BridgeError::new(error.code, error.message.clone())
        .with_field("retryable", error.retryable);
    match error.asr_code {
        Some(asr_code) => bridged.with_field("asr_code", asr_code),
        None => bridged,
    }
}

fn failure_error(failure: Failure) -> BridgeError {
    match failure {
        Failure::Security(error) => BridgeError::new(MEDIA_SAVE_SOURCE_DENIED, error.to_string()),
        Failure::Job(error) => job_error(&error),
    }
}

/// 可选的布尔参数：缺省或 null 为 `None`，别的类型回 `TUI_BRIDGE_BAD_REQUEST`。
fn optional_bool(params: &Value, name: &str) -> Result<Option<bool>, BridgeError> {
    match params.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(_) => Err(bad_param(name)),
    }
}

/// 导出格式：缺省或 null 为空，要是字符串数组。
fn formats(params: &Value) -> Result<Vec<String>, BridgeError> {
    match params.get(PARAM_FORMATS) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| item.as_str().map(str::to_owned))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| bad_param(PARAM_FORMATS)),
        Some(_) => Err(bad_param(PARAM_FORMATS)),
    }
}

/// 裁剪起止：缺省或 null 当没给（秒数或时刻字符串由 `options::parse` 判）。
fn time_param<'a>(params: &'a Value, name: &str) -> Option<&'a Value> {
    params.get(name).filter(|value| !value.is_null())
}

/// 解析参数（不碰宿主状态，单测直接调）；`required_str` 已去掉首尾空白、拒掉空串。
fn parse_request(params: &Value) -> Result<Request, BridgeError> {
    let thread_id = required_str(params, PARAM_THREAD_ID)?;
    let path = required_str(params, PARAM_PATH)?;
    let formats = formats(params)?;
    let options = options::parse(RawOptions {
        speakers: optional_bool(params, PARAM_SPEAKERS)?,
        timestamps: optional_bool(params, PARAM_TIMESTAMPS)?,
        formats: &formats,
        start: time_param(params, PARAM_START),
        end: time_param(params, PARAM_END),
        output: None,
        language: optional_str(params, PARAM_LANGUAGE),
    })
    .map_err(|error| job_error(&error))?;
    Ok(Request {
        thread_id: thread_id.to_owned(),
        path: path.to_owned(),
        options,
    })
}

/// 源文件：相对路径接在这条对话的工作目录下，再按对话访问范围裁决（越界、私有目录拒绝），要是已存在的普通文件。
async fn resolve_source(
    state: &AppState,
    thread_id: &str,
    raw: &str,
) -> Result<PathBuf, BridgeError> {
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    resolver.resolve_async(thread_id).await;
    let guard = state.fs_guard.read().await;
    let effective = if Path::new(raw).is_absolute() {
        raw.to_owned()
    } else {
        let joined = guard.cwd_for_thread(Some(thread_id)).join(raw);
        joined.to_string_lossy().into_owned()
    };
    validate_source(&guard, &effective, thread_id).map_err(failure_error)
}

fn next_job_id() -> String {
    format!("{JOB_ID_PREFIX}{}", JOB_SEQ.fetch_add(1, Ordering::Relaxed))
}

async fn transcribe(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    let request = parse_request(params)?;
    let state = crate::host::app_state();
    let source = resolve_source(state, &request.thread_id, &request.path).await?;
    let resource_dir = crate::host::context()
        .ok()
        .and_then(|context| context.paths().resource_dir())
        .ok_or_else(|| job_error(&JobError::ffmpeg_missing()))?;
    let job_id = next_job_id();
    let conn = Arc::clone(conn);
    let id = job_id.clone();
    tokio::spawn(async move {
        let data = run_in_background(state, &id, &resource_dir, request, source).await;
        conn.push_event(events::MEDIA_TRANSCRIBE_PROGRESS, data);
    });
    Ok(json!({ "job_id": job_id }))
}

/// 后台跑完一次转写，回推送的 `data`。日志只记错误码，不记路径和文字。
async fn run_in_background(
    state: &AppState,
    job_id: &str,
    resource_dir: &Path,
    request: Request,
    source: PathBuf,
) -> Value {
    match run_job(resource_dir, source.clone(), request.options.clone()).await {
        Ok(outcome) => {
            let result = deliver(state, &request, &source, outcome).await;
            json!({ "job_id": job_id, "stage": STAGE_DONE, "result": to_json(&result) })
        }
        Err(error) => {
            tracing::warn!(target: "media_transcribe", code = error.code, "terminal transcribe failed");
            json!({
                "job_id": job_id,
                "stage": STAGE_FAILED,
                "code": error.code,
                "asr_code": error.asr_code,
                "message": error.message,
                "retryable": error.retryable,
            })
        }
    }
}

/// 交回：导出与超长自动保存写进这条对话的 `transcripts/`（不可用时退回对话私有的 `out/`），同网关。
async fn deliver(
    state: &AppState,
    request: &Request,
    source: &Path,
    outcome: JobOutcome,
) -> output::TranscribeResponse {
    let export_dir = {
        let guard = state.fs_guard.read().await;
        export::export_dir_for_thread(&guard, &request.thread_id, &state.conversations_dir())
    };
    let generated_at = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false);
    let delivery = Delivery {
        options: &request.options,
        source,
        save_to: None,
        export_dir,
        generated_at: &generated_at,
    };
    output::deliver(outcome, delivery).await
}

#[cfg(test)]
#[path = "media_tests.rs"]
mod tests;
