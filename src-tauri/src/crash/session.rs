//! 会话级退出原因记录：启动写标记、判定上次会话怎么结束、退出时记原因。
//!
//! - 启动（[`begin_session`]）：上次的 `session.json` 还在 → 上次没有走到干净退出；
//!   若该会话留下 panic 事件则判为 panic，版本号变了判为更新重启（Windows 安装器直接
//!   结束进程，`RunEvent::Exit` 不会触发），否则判为「异常结束（原因未知）」。
//! - 退出：各退出入口先 [`set_exit_intent`] 登记意图（先登记者为准），`RunEvent::Exit`
//!   里 [`record_session_end`] 落一条结束记录并删除标记。
//! - 会话内事件（panic / WebView 重载 / 渲染进程崩溃）走 [`record_event`]，每会话限量。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

use super::exit_constants::{
    DETAIL_MAX_CHARS, EXIT_EVENTS_PER_SESSION_MAX, EXIT_HISTORY_FILE, EXIT_HISTORY_MAX_RECORDS,
    SESSION_MARKER_FILE,
};
use super::exit_record::{
    now_rfc3339, ExitReason, ExitRecord, ExitRecordKind, LastExitStatus, SessionMarker,
};
use super::exit_store;
use crate::security::redaction::redact_and_truncate;

const LOG_TARGET: &str = "stabledge::exit";
/// 标记文件损坏、读不出会话 id 时结束记录里的占位。
const UNKNOWN_SESSION: &str = "unknown";

pub(super) const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// 本次会话的落盘位置与身份。
#[derive(Debug, Clone)]
pub(super) struct SessionContext {
    pub history_path: PathBuf,
    pub marker_path: PathBuf,
    pub session: String,
    pub started_at: String,
    pub version: String,
}

static CONTEXT: OnceLock<SessionContext> = OnceLock::new();
static LAST_EXIT: OnceLock<LastExitStatus> = OnceLock::new();
static PENDING_INTENT: Mutex<Option<ExitReason>> = Mutex::new(None);
static SESSION_ENDED: AtomicBool = AtomicBool::new(false);
static EVENTS_WRITTEN: AtomicU32 = AtomicU32::new(0);
static MAIN_PAGE_LOADS: AtomicU32 = AtomicU32::new(0);

/// 启动入口：只在第一实例的 `setup` 开头调用一次（第二实例进不了 setup，不能动标记与历史）。
pub fn begin_session(logs_dir: &Path) {
    let (context, status) = start_in(logs_dir, APP_VERSION, &now_rfc3339());
    if let Some(previous) = &status.previous {
        tracing::info!(
            target: LOG_TARGET,
            reason = ?previous.reason,
            abnormal = status.abnormal,
            incidents = status.incidents.len(),
            "previous session end classified"
        );
    }
    let _ = CONTEXT.set(context);
    let _ = LAST_EXIT.set(status);
}

/// 上次会话的结束状态；会话尚未开始（极早期失败）时返回空状态。
pub fn last_exit_status() -> LastExitStatus {
    LAST_EXIT.get().cloned().unwrap_or(LastExitStatus {
        previous: None,
        abnormal: false,
        incidents: Vec::new(),
    })
}

/// 登记本次退出的意图；同一会话只认第一次登记。
pub fn set_exit_intent(reason: ExitReason) {
    register_intent(&PENDING_INTENT, reason);
}

/// 已登记的退出意图；还没有任何入口登记过时为 `None`。
/// 只有图形版读（退出时静默安装、渲染进程崩溃提示）。
#[cfg(feature = "gui")]
pub fn exit_intent() -> Option<ExitReason> {
    read_intent(&PENDING_INTENT)
}

fn register_intent(slot: &Mutex<Option<ExitReason>>, reason: ExitReason) {
    let mut pending = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if pending.is_none() {
        *pending = Some(reason);
    }
}

fn read_intent(slot: &Mutex<Option<ExitReason>>) -> Option<ExitReason> {
    *slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 落结束记录并删除会话标记；整个进程只生效一次。
pub fn record_session_end() {
    if SESSION_ENDED.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(context) = CONTEXT.get() else {
        return;
    };
    let reason = read_intent(&PENDING_INTENT).unwrap_or(ExitReason::Normal);
    if let Err(error) = end_in(context, reason, &now_rfc3339()) {
        tracing::warn!(target: LOG_TARGET, error = %error, "record session end failed");
    }
}

/// 登记意图后立即落结束记录：用于 `app.restart()` 这类不保证回到事件循环的出口。
pub fn end_session(reason: ExitReason) {
    set_exit_intent(reason);
    record_session_end();
}

/// 记录一条会话内异常事件（不结束会话）。
pub fn record_event(reason: ExitReason, detail: Option<&str>) {
    let Some(context) = CONTEXT.get() else {
        return;
    };
    if !reserve_event_slot() {
        return;
    }
    let mut record = incident(context, reason, now_rfc3339());
    record.detail = detail.map(|text| redact_and_truncate(text, DETAIL_MAX_CHARS));
    if let Err(error) = exit_store::append_record(&context.history_path, &record) {
        tracing::warn!(target: LOG_TARGET, error = %error, "record exit incident failed");
    }
}

/// 主窗口每次开始加载页面时调用：第一次是冷启动加载，之后的都算重载。
pub fn note_main_page_load_started(label: &str) {
    if MAIN_PAGE_LOADS.fetch_add(1, Ordering::SeqCst) > 0 {
        record_event(ExitReason::WebviewReload, Some(label));
    }
}

/// 测试用：只做 [`begin_session`] 的落盘部分（判定、重写历史、写标记），不设进程级上下文。
#[cfg(test)]
pub(crate) fn begin_session_files_in(logs_dir: &Path) {
    let _ = start_in(logs_dir, APP_VERSION, &now_rfc3339());
}

pub(super) fn context() -> Option<&'static SessionContext> {
    CONTEXT.get()
}

/// 本会话事件额度：超过 [`EXIT_EVENTS_PER_SESSION_MAX`] 后不再落盘。
pub(super) fn reserve_event_slot() -> bool {
    EVENTS_WRITTEN.fetch_add(1, Ordering::SeqCst) < EXIT_EVENTS_PER_SESSION_MAX
}

pub(super) fn incident(context: &SessionContext, reason: ExitReason, at: String) -> ExitRecord {
    let mut record = ExitRecord::new(
        ExitRecordKind::Incident,
        reason,
        at,
        &context.session,
        &context.version,
    );
    record.started_at = Some(context.started_at.clone());
    record
}

/// 判定上次会话并开始本次会话：滚动历史、写新标记。IO 失败只记日志。
fn start_in(logs_dir: &Path, version: &str, now: &str) -> (SessionContext, LastExitStatus) {
    let history_path = logs_dir.join(EXIT_HISTORY_FILE);
    let marker_path = logs_dir.join(SESSION_MARKER_FILE);
    let mut records = exit_store::read_history(&history_path);
    let marker_present = exit_store::marker_exists(&marker_path);
    let marker = exit_store::read_marker(&marker_path);
    let (appended, status) =
        classify_previous(marker_present, marker.as_ref(), &records, version, now);
    records.extend(appended);
    let records = exit_store::keep_last(records, EXIT_HISTORY_MAX_RECORDS);
    if let Err(error) = exit_store::rewrite_history(&history_path, &records) {
        tracing::warn!(target: LOG_TARGET, error = %error, "roll exit history failed");
    }
    let context = SessionContext {
        history_path,
        marker_path,
        session: uuid::Uuid::new_v4().simple().to_string(),
        started_at: now.to_string(),
        version: version.to_string(),
    };
    let next = SessionMarker {
        session: context.session.clone(),
        started_at: context.started_at.clone(),
        version: context.version.clone(),
        pid: std::process::id(),
    };
    if let Err(error) = exit_store::write_marker(&context.marker_path, &next) {
        tracing::warn!(target: LOG_TARGET, error = %error, "write session marker failed");
    }
    (context, status)
}

fn end_in(context: &SessionContext, reason: ExitReason, now: &str) -> std::io::Result<()> {
    let mut record = ExitRecord::new(
        ExitRecordKind::SessionEnd,
        reason,
        now.to_string(),
        &context.session,
        &context.version,
    );
    record.started_at = Some(context.started_at.clone());
    exit_store::append_record(&context.history_path, &record)?;
    exit_store::remove_marker(&context.marker_path)
}

/// 纯函数：根据上次标记与历史判定上次会话的结束记录。返回值第一项是需要补写的结束记录。
pub(super) fn classify_previous(
    marker_present: bool,
    marker: Option<&SessionMarker>,
    records: &[ExitRecord],
    current_version: &str,
    now: &str,
) -> (Option<ExitRecord>, LastExitStatus) {
    let marker_session = marker.map(|m| m.session.as_str());
    let already_ended = marker_session.is_some_and(|session| {
        records
            .iter()
            .any(|r| r.kind == ExitRecordKind::SessionEnd && r.session == session)
    });
    let (appended, end) = if marker_present && !already_ended {
        let end = synthesize_end(marker, records, current_version, now);
        (Some(end.clone()), Some(end))
    } else {
        let last = records
            .iter()
            .rev()
            .find(|r| r.kind == ExitRecordKind::SessionEnd)
            .cloned();
        (None, last)
    };
    let incidents = end
        .as_ref()
        .map(|end| incidents_of(records, end))
        .unwrap_or_default();
    let abnormal = end.as_ref().is_some_and(|end| end.reason.is_abnormal());
    let status = LastExitStatus {
        previous: end,
        abnormal,
        incidents,
    };
    (appended, status)
}

fn synthesize_end(
    marker: Option<&SessionMarker>,
    records: &[ExitRecord],
    current_version: &str,
    now: &str,
) -> ExitRecord {
    let session = marker.map_or(UNKNOWN_SESSION, |m| m.session.as_str());
    let version = marker.map_or("", |m| m.version.as_str());
    let panic = marker.and_then(|m| {
        records.iter().rev().find(|r| {
            r.kind == ExitRecordKind::Incident
                && r.reason == ExitReason::Panic
                && r.session == m.session
        })
    });
    let mut end = match panic {
        Some(panic) => ExitRecord {
            kind: ExitRecordKind::SessionEnd,
            ..panic.clone()
        },
        None => {
            let version_changed = marker.is_some_and(|m| m.version != current_version);
            let reason = if version_changed {
                ExitReason::UpdateRestart
            } else {
                ExitReason::Unclean
            };
            ExitRecord::new(
                ExitRecordKind::SessionEnd,
                reason,
                now.to_string(),
                session,
                version,
            )
        }
    };
    end.started_at = marker.map(|m| m.started_at.clone());
    end
}

/// 结束记录所属会话的事件；panic 结束时不重复列出被提升为结束原因的那条 panic。
fn incidents_of(records: &[ExitRecord], end: &ExitRecord) -> Vec<ExitRecord> {
    records
        .iter()
        .filter(|r| r.kind == ExitRecordKind::Incident && r.session == end.session)
        .filter(|r| !(r.reason == end.reason && r.at == end.at))
        .cloned()
        .collect()
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
