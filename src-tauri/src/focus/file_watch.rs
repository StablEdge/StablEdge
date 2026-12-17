//! 日志文件盯梢：专注模式盯本机或 SSH 远端的日志文件，按行找报错，命中就把那一刻的前后文
//! 发给前端（[`FocusFileEventPayload::Hit`]）。系统里自己开的终端读不到文字，让它把输出
//! `tee` 到文件再盯这个文件。
//!
//! 判定见 [`super::log_scan`]，本机读取见 [`super::file_tail`]，远端跟读见 [`super::file_remote`]。
//! 文件暂时不在或连接断了不算结束，只报状态；被叫停发 `focus_watch_stopped`（与画面盯梢同一个）。

use super::file_remote;
use super::file_tail::{self, LocalTail, MAX_BYTES_PER_TICK};
use super::log_scan::{validate_patterns, LineMatcher, LogScanner, ScanEvent};
use super::watch::{self, FocusStopReason};
use crate::ipc::constants::events as ipc_events;
use crate::remote::ConnectionManager;
use crate::security::redaction::redact_sensitive;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};

pub(super) const TICK: Duration = Duration::from_secs(1);
/// 每隔这么久报一次状态（每秒行数、累计跳过），状态变了立即报。
const STATUS_EVERY: Duration = Duration::from_secs(5);
pub const PATH_MAX_CHARS: usize = 1024;
pub const PEEK_DEFAULT_LINES: usize = 6;
pub const PEEK_MAX_LINES: usize = 200;

/// 盯哪个文件。
#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FocusFileSource {
    Local { path: String },
    Ssh { profile_id: String, path: String },
}

impl FocusFileSource {
    pub fn validate(&self) -> Result<(), String> {
        let path = match self {
            Self::Local { path } => path,
            Self::Ssh { profile_id, path } => {
                if profile_id.trim().is_empty() {
                    return Err("没有选 SSH 连接".to_owned());
                }
                path
            }
        };
        if path.trim().is_empty() || path.chars().count() > PATH_MAX_CHARS {
            return Err(format!(
                "文件路径不能为空，也不能超过 {PATH_MAX_CHARS} 个字"
            ));
        }
        Ok(())
    }
}

/// 文件用的触发规则：关键词与忽略行（与终端共用一套，文件没有退出码）。
#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct FileTriggerRules {
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub ignore: Vec<String>,
}

impl FileTriggerRules {
    pub fn validate(&self) -> Result<(), String> {
        validate_patterns(&self.keywords, &self.ignore)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum FocusFileState {
    Live,
    /// 文件暂时不在 / 读不了，等它回来。
    Waiting,
    /// SSH 连接断了，定时重连。
    Disconnected,
}

/// `focus_file_event` 事件 payload。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FocusFileEventPayload {
    /// 新的一类报错：命中行与前后文，已脱敏。
    Hit {
        watch_id: String,
        class_id: u32,
        keyword: String,
        line: String,
        excerpt: String,
    },
    /// 报过的那类又出现了，`count` 是报出后累计的次数。
    Repeat {
        watch_id: String,
        class_id: u32,
        count: u32,
    },
    Status {
        watch_id: String,
        state: FocusFileState,
        lines_per_sec: u32,
        /// 本次盯梢累计跳过（读不过来）的字节数。
        skipped_bytes: u64,
        message: String,
    },
}

/// 扫描 + 发事件：本机与远端两种读法共用。
pub(super) struct Pump<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    watch_id: &'a str,
    scanner: LogScanner,
    state: Option<(FocusFileState, String)>,
    skipped_bytes: u64,
    status_at: Instant,
    lines_at_status: u64,
}

impl<'a, R: Runtime> Pump<'a, R> {
    fn new(app: &'a AppHandle<R>, watch_id: &'a str, rules: &FileTriggerRules) -> Self {
        Self {
            app,
            watch_id,
            scanner: LogScanner::new(LineMatcher::new(&rules.keywords, &rules.ignore)),
            state: None,
            skipped_bytes: 0,
            status_at: Instant::now(),
            lines_at_status: 0,
        }
    }

    pub(super) fn feed(&mut self, text: &str, skipped_bytes: u64) {
        if skipped_bytes > 0 {
            self.skipped_bytes += skipped_bytes;
            self.scanner.break_context();
        }
        if !text.is_empty() {
            let events = self.scanner.feed(text, Instant::now());
            self.emit_scan(events);
        }
    }

    pub(super) fn restart(&mut self) {
        self.scanner.break_context();
    }

    pub(super) fn tick(&mut self) {
        let now = Instant::now();
        let events = self.scanner.tick(now);
        self.emit_scan(events);
        if now.duration_since(self.status_at) >= STATUS_EVERY {
            self.emit_status();
        }
    }

    pub(super) fn set_state(&mut self, state: FocusFileState, message: impl Into<String>) {
        let next = (state, message.into());
        if self.state.as_ref() != Some(&next) {
            self.state = Some(next);
            self.emit_status();
        }
    }

    fn emit_status(&mut self) {
        let now = Instant::now();
        let secs = now.duration_since(self.status_at).as_secs_f64().max(1.0);
        let lines = self.scanner.lines_seen() - self.lines_at_status;
        self.status_at = now;
        self.lines_at_status = self.scanner.lines_seen();
        let (state, message) = self
            .state
            .clone()
            .unwrap_or((FocusFileState::Live, String::new()));
        self.emit(FocusFileEventPayload::Status {
            watch_id: self.watch_id.to_owned(),
            state,
            lines_per_sec: (lines as f64 / secs).round() as u32,
            skipped_bytes: self.skipped_bytes,
            message,
        });
    }

    fn emit_scan(&self, events: Vec<ScanEvent>) {
        for event in events {
            self.emit(match event {
                ScanEvent::Hit {
                    class_id,
                    keyword,
                    line,
                    excerpt,
                } => FocusFileEventPayload::Hit {
                    watch_id: self.watch_id.to_owned(),
                    class_id,
                    keyword,
                    line: redact_sensitive(line),
                    excerpt: redact_sensitive(excerpt),
                },
                ScanEvent::Repeat { class_id, count } => FocusFileEventPayload::Repeat {
                    watch_id: self.watch_id.to_owned(),
                    class_id,
                    count,
                },
            });
        }
    }

    fn emit(&self, payload: FocusFileEventPayload) {
        if let Err(error) = self.app.emit(ipc_events::FOCUS_FILE_EVENT, payload) {
            tracing::warn!(%error, "focus file watch could not emit an event");
        }
    }
}

/// 开始盯一个文件，返回盯梢 id。来源与规则由调用方先校验。
pub fn start<R: Runtime>(
    app: AppHandle<R>,
    remote: Arc<ConnectionManager>,
    source: FocusFileSource,
    rules: FileTriggerRules,
) -> String {
    let (watch_id, stop) = watch::register();
    let run_id = watch_id.clone();
    crate::runtime::spawn_background(async move {
        let mut pump = Pump::new(&app, &run_id, &rules);
        let (reason, message) = match source {
            FocusFileSource::Local { path } => {
                run_local(&mut pump, PathBuf::from(path), &stop).await
            }
            FocusFileSource::Ssh { profile_id, path } => {
                file_remote::run(&mut pump, &remote, &profile_id, &path, &stop).await
            }
        };
        watch::finish(run_id.clone(), reason, message);
    });
    watch_id
}

async fn run_local<R: Runtime>(
    pump: &mut Pump<'_, R>,
    path: PathBuf,
    stop: &AtomicBool,
) -> (FocusStopReason, String) {
    let opened = tokio::task::spawn_blocking(move || LocalTail::at_end(&path)).await;
    let mut tail = match opened {
        Ok(Ok(tail)) => tail,
        Ok(Err(error)) => {
            return (
                FocusStopReason::TargetGone,
                format!("读不了这个文件：{error}"),
            )
        }
        Err(error) => return (FocusStopReason::CaptureFailed, error.to_string()),
    };
    pump.set_state(FocusFileState::Live, "");
    loop {
        if stop.load(Ordering::SeqCst) {
            return (FocusStopReason::Requested, String::new());
        }
        let read = tokio::task::spawn_blocking(move || {
            let result = tail.read_new(MAX_BYTES_PER_TICK);
            (tail, result)
        })
        .await;
        let result = match read {
            Ok((back, result)) => {
                tail = back;
                result
            }
            Err(error) => return (FocusStopReason::CaptureFailed, error.to_string()),
        };
        match result {
            Ok(Some(chunk)) => {
                pump.set_state(FocusFileState::Live, "");
                if chunk.restarted {
                    pump.restart();
                }
                pump.feed(&chunk.text, chunk.skipped_bytes);
            }
            Ok(None) => pump.set_state(FocusFileState::Waiting, "文件暂时不在，等它重新出现"),
            Err(error) => {
                pump.set_state(FocusFileState::Waiting, format!("读不了这个文件：{error}"))
            }
        }
        pump.tick();
        tokio::time::sleep(TICK).await;
    }
}

/// 文件最后几行（已脱敏），给选择弹窗的试读与专注栏的缩略图。
pub async fn peek(
    remote: &ConnectionManager,
    source: &FocusFileSource,
    lines: usize,
) -> Result<String, String> {
    let lines = lines.clamp(1, PEEK_MAX_LINES);
    let text = match source {
        FocusFileSource::Local { path } => {
            let path = PathBuf::from(path);
            tokio::task::spawn_blocking(move || file_tail::peek_local(&path, lines))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| format!("读不了这个文件：{error}"))?
        }
        FocusFileSource::Ssh { profile_id, path } => {
            file_remote::peek(remote, profile_id, path, lines).await?
        }
    };
    Ok(redact_sensitive(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_and_events_use_wire_names() {
        let source: FocusFileSource = serde_json::from_value(serde_json::json!({
            "kind": "ssh", "profile_id": "p1", "path": "/var/log/app.log"
        }))
        .unwrap();
        assert!(source.validate().is_ok());
        let blank = FocusFileSource::Local { path: " ".into() };
        assert!(blank.validate().is_err());
        let json = serde_json::to_value(FocusFileEventPayload::Repeat {
            watch_id: "w".into(),
            class_id: 3,
            count: 37,
        })
        .unwrap();
        assert_eq!(json["kind"], "repeat");
        assert_eq!(json["count"], 37);
    }

    #[test]
    fn rules_default_to_empty_lists() {
        let rules: FileTriggerRules = serde_json::from_value(serde_json::json!({})).unwrap();
        assert!(rules.keywords.is_empty() && rules.ignore.is_empty());
        assert!(rules.validate().is_ok());
    }
}
