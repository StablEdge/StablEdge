//! 预览请求 → 本地文件 → HTTP 响应。全部同步、无 Tauri 依赖，handler 在
//! `spawn_blocking` 里调用，测试直接驱动。请求路径解析与测试入口 `serve*` 在
//! `serve_resolve.rs`（图形版）。

use super::constants::{
    ACCEPT_RANGES_BYTES, CACHE_CONTROL_NO_STORE, CSP_FRAME_ANCESTORS_SELF, ERROR_BODY_MIME,
    LOG_TARGET, NOSNIFF, PREVIEW_ERROR_CODE_HEADER,
};
use super::mime::mime_for_path;
use super::range::{content_range, plan_range, unsatisfied_range, PreviewLimits, RangePlan};
use super::read_budget::{global_read_budget, ReadBudget};
use super::size_policy::{
    budget_refusal, buffer_refusal, effective_limits, size_class, too_large_refusal,
    PreviewRefusal, SubresourcePolicy,
};
use axum::http::header::{
    ACCEPT_RANGES, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_SECURITY_POLICY,
    CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderName, HeaderValue, Response, StatusCode};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// 已通过全部校验、可以读取的文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedFile {
    pub root_id: String,
    pub path: PathBuf,
}

/// 日志用的脱敏描述：只留扩展名，不出现目录名与文件名。
fn redacted_ext(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn set_header(resp: &mut Response<Vec<u8>>, name: HeaderName, value: &str) {
    if let Ok(value) = HeaderValue::from_str(value) {
        resp.headers_mut().insert(name, value);
    }
}

fn base_response(status: StatusCode, body: Vec<u8>, mime: &str) -> Response<Vec<u8>> {
    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    set_header(&mut resp, CONTENT_TYPE, mime);
    set_header(&mut resp, CACHE_CONTROL, CACHE_CONTROL_NO_STORE);
    set_header(&mut resp, X_CONTENT_TYPE_OPTIONS, NOSNIFF);
    set_header(&mut resp, CONTENT_SECURITY_POLICY, CSP_FRAME_ANCESTORS_SELF);
    resp
}

/// 纯文本错误响应（正文只有状态短语，不回显路径）。
pub(crate) fn error_response(status: StatusCode) -> Response<Vec<u8>> {
    let body = status
        .canonical_reason()
        .unwrap_or_default()
        .as_bytes()
        .to_vec();
    base_response(status, body, ERROR_BODY_MIME)
}

/// 带具名错误码的错误响应：码放在 [`PREVIEW_ERROR_CODE_HEADER`]，正文写清原因（不回显路径）。
pub(crate) fn refusal_response(refusal: &PreviewRefusal) -> Response<Vec<u8>> {
    let mut resp = base_response(
        refusal.status,
        refusal.message.as_bytes().to_vec(),
        ERROR_BODY_MIME,
    );
    if let Ok(name) = HeaderName::from_bytes(PREVIEW_ERROR_CODE_HEADER.as_bytes()) {
        set_header(&mut resp, name, refusal.code);
    }
    resp
}

/// 读取失败的原因：缓冲区申请不到要单独报，其余按 IO 错误处理。
enum ReadFailure {
    Buffer,
    Io(std::io::Error),
}

/// 从 `start` 起读 `len` 字节：先按 `len` 预留缓冲区（申请不到不 panic），再按 `chunk`
/// 分块读入。响应体只能一次性交给 WebView，所以这里不是真流式，只是避免一次性大 read。
fn read_window(path: &Path, start: u64, len: u64, chunk: u64) -> Result<Vec<u8>, ReadFailure> {
    let capacity = usize::try_from(len).map_err(|_| ReadFailure::Buffer)?;
    let mut buf = Vec::new();
    buf.try_reserve_exact(capacity)
        .map_err(|_| ReadFailure::Buffer)?;
    let mut file = std::fs::File::open(path).map_err(ReadFailure::Io)?;
    file.seek(SeekFrom::Start(start)).map_err(ReadFailure::Io)?;
    let mut reader = file.take(len);
    let mut block = vec![0_u8; usize::try_from(chunk.clamp(1, len.max(1))).unwrap_or(1)];
    loop {
        let n = reader.read(&mut block).map_err(ReadFailure::Io)?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&block[..n]);
    }
    Ok(buf)
}

/// 读文件并按 Range 规划拼响应（子资源上限取默认值）。`head` 为真时只回响应头。
pub(crate) fn read_response(
    file: &ResolvedFile,
    range: Option<&str>,
    head: bool,
    limits: &PreviewLimits,
) -> Response<Vec<u8>> {
    read_response_with_policy(file, range, head, limits, &SubresourcePolicy::default())
}

/// 同 [`read_response`]，子资源整块上限与读块大小由 `policy` 给出（测试注入小值）。
pub(crate) fn read_response_with_policy(
    file: &ResolvedFile,
    range: Option<&str>,
    head: bool,
    limits: &PreviewLimits,
    policy: &SubresourcePolicy,
) -> Response<Vec<u8>> {
    read_response_with_budget(file, range, head, limits, policy, global_read_budget())
}

/// 同 [`read_response_with_policy`]，整块读取的在途字节从 `budget` 预占（测试注入小预算）。
/// 预占失败返回 503 `PREVIEW_READ_BUFFER_UNAVAILABLE`；预占在响应体读完、本函数返回时释放。
pub(crate) fn read_response_with_budget(
    file: &ResolvedFile,
    range: Option<&str>,
    head: bool,
    limits: &PreviewLimits,
    policy: &SubresourcePolicy,
    budget: &ReadBudget,
) -> Response<Vec<u8>> {
    let mime = mime_for_path(&file.path);
    let Ok(meta) = std::fs::metadata(&file.path) else {
        return error_response(StatusCode::NOT_FOUND);
    };
    let len = meta.len();
    let class = size_class(&file.path);
    let limits = effective_limits(class, limits, policy);
    let (status, start, count) = match plan_range(range, len, &limits) {
        RangePlan::Full => (StatusCode::OK, 0, len),
        RangePlan::Partial { start, end } => (StatusCode::PARTIAL_CONTENT, start, end - start + 1),
        RangePlan::Unsatisfiable => {
            let mut resp = error_response(StatusCode::RANGE_NOT_SATISFIABLE);
            set_header(&mut resp, CONTENT_RANGE, &unsatisfied_range(len));
            return resp;
        }
        RangePlan::TooLarge => {
            tracing::warn!(
                target: LOG_TARGET,
                root_id = file.root_id.as_str(), ext = %redacted_ext(&file.path), bytes = len,
                "preview file too large for a full response; range required"
            );
            return refusal_response(&too_large_refusal(class, limits.max_full_bytes));
        }
    };
    // 只给整块读取记账：Range 单段最多 8 MiB，音视频拖动不应被大文件挤掉。
    let _permit = if head || status != StatusCode::OK {
        None
    } else {
        let Some(permit) = budget.try_acquire(count) else {
            tracing::warn!(
                target: LOG_TARGET,
                root_id = file.root_id.as_str(), ext = %redacted_ext(&file.path), bytes = count,
                in_flight = budget.in_flight(),
                "preview in-flight read budget exhausted"
            );
            return refusal_response(&budget_refusal(count));
        };
        Some(permit)
    };
    let body = if head {
        Vec::new()
    } else {
        match read_window(&file.path, start, count, policy.read_chunk_bytes) {
            Ok(body) => body,
            Err(ReadFailure::Buffer) => {
                tracing::warn!(
                    target: LOG_TARGET,
                    root_id = file.root_id.as_str(), ext = %redacted_ext(&file.path), bytes = count,
                    "preview read buffer unavailable"
                );
                return refusal_response(&buffer_refusal(count));
            }
            Err(ReadFailure::Io(e)) => {
                tracing::warn!(
                    target: LOG_TARGET,
                    root_id = file.root_id.as_str(), ext = %redacted_ext(&file.path), error = %e.kind(),
                    "preview file read failed"
                );
                return error_response(StatusCode::NOT_FOUND);
            }
        }
    };
    let mut resp = base_response(status, body, mime);
    set_header(&mut resp, ACCEPT_RANGES, ACCEPT_RANGES_BYTES);
    if head {
        set_header(&mut resp, CONTENT_LENGTH, &count.to_string());
    }
    if status == StatusCode::PARTIAL_CONTENT {
        set_header(
            &mut resp,
            CONTENT_RANGE,
            &content_range(start, start + count - 1, len),
        );
    }
    resp
}
