//! 终端盯梢：专注模式盯应用内的终端（本地 / SSH），按文字而不是画面判定要不要叫 agent。
//!
//! 两种触发：输出里出现报错关键词（整词、不分大小写，跳过提示符那一行的命令回显与含忽略词的行）；
//! 命令以非 0 退出码结束（只有会输出结束标记的本地 PowerShell / Bash 能识别）。
//! 命中发 `focus_terminal_trigger`，终端关了或被叫停发 `focus_watch_stopped`（与画面盯梢同一个）。

use super::log_scan::{truncate, validate_patterns, LineMatcher};
use super::watch::{self, FocusStopReason, WatchOwner};
use crate::ipc::constants::events as ipc_events;
use crate::security::redaction::redact_sensitive;
use crate::terminal::outcome::CodeSource;
use crate::terminal::TerminalSessionManager;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::time::Instant;

/// 每次等新输出最多等这么久（秒）：同时也是叫停的响应时间。
const POLL_SECS: u64 = 1;
/// 两次触发之间至少隔这么久：刷屏的报错日志不该每行一个事件，后面的由前端攒批合并。
const MIN_EMIT_GAP: Duration = Duration::from_secs(1);
/// 没换行的半行最多攒这么长，超了按一行处理（进度条之类不换行的输出）。
const PARTIAL_LINE_MAX_CHARS: usize = 4096;
/// 事件里带的那一行最多这么长。
const TRIGGER_LINE_MAX_CHARS: usize = 300;
pub const EXCERPT_DEFAULT_LINES: usize = 60;
pub const EXCERPT_MAX_LINES: usize = 200;
const EXCERPT_LINE_MAX_CHARS: usize = 400;

/// PowerShell `PS D:\x> `、CMD `C:\x>`、bash `user@host:~$ ` 开头的行是提示符加用户敲的命令，
/// `cat error.log` 不算报错。
static PROMPT_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(PS [^>]*> |[A-Za-z]:\\[^>]*>|[\w.-]+@[\w.-]+:[^\s]*[$#] )")
        .expect("valid prompt regex")
});

/// 用户在专注栏里设的触发规则。
#[derive(Debug, Clone, Deserialize, Serialize, specta::Type)]
pub struct TerminalTriggerRules {
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(default)]
    pub exit_code: bool,
    /// 含这些词的行不算报错（子串、不分大小写）。
    #[serde(default)]
    pub ignore: Vec<String>,
}

impl TerminalTriggerRules {
    pub fn validate(&self) -> Result<(), String> {
        validate_patterns(&self.keywords, &self.ignore)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum FocusTerminalTriggerReason {
    Keyword,
    ExitCode,
}

/// `focus_terminal_trigger` 事件 payload。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct FocusTerminalTriggerPayload {
    pub watch_id: String,
    pub shell_id: String,
    pub reason: FocusTerminalTriggerReason,
    pub keyword: Option<String>,
    pub exit_code: Option<i32>,
    /// 退出码触发时这个码从哪来：`collapsed` 是 PowerShell 只知道失败、码折成 1（照常触发，
    /// cmdlet 失败是真失败，只是让卡片说清）。关键词触发时为空。
    pub code_source: Option<CodeSource>,
    /// 命中的那一行，已脱敏（退出码触发时为空）。远程投送会把它推到手机上。
    pub line: String,
}

/// 按行找关键词；没换行的尾巴留到下一段再判。
struct KeywordDetector {
    matcher: LineMatcher,
    partial: String,
}

impl KeywordDetector {
    fn new(keywords: &[String], ignore: &[String]) -> Self {
        Self {
            matcher: LineMatcher::new(keywords, ignore),
            partial: String::new(),
        }
    }

    /// 返回这段输出里第一处命中：（原样的关键词，那一行）。
    fn feed(&mut self, delta: &str) -> Option<(String, String)> {
        self.partial.push_str(delta);
        let mut hit = None;
        while let Some(end) = self.partial.find('\n') {
            let line: String = self.partial.drain(..=end).collect();
            if hit.is_none() {
                hit = self.check(line.trim_end());
            }
        }
        if self.partial.chars().count() > PARTIAL_LINE_MAX_CHARS {
            let line = std::mem::take(&mut self.partial);
            if hit.is_none() {
                hit = self.check(&line);
            }
        }
        hit
    }

    fn check(&self, line: &str) -> Option<(String, String)> {
        if PROMPT_LINE.is_match(line.trim_start()) {
            return None;
        }
        self.matcher
            .check(line)
            .map(|keyword| (keyword, truncate(line.trim(), TRIGGER_LINE_MAX_CHARS)))
    }
}

/// 终端最近 `lines` 行（去掉末尾空行，每行截断），给专注轮次附给 agent。调用方负责脱敏。
pub fn excerpt(output: &str, lines: usize) -> String {
    let all: Vec<&str> = output.trim_end().lines().collect();
    let start = all.len().saturating_sub(lines.clamp(1, EXCERPT_MAX_LINES));
    all[start..]
        .iter()
        .map(|line| truncate(line.trim_end(), EXCERPT_LINE_MAX_CHARS))
        .collect::<Vec<_>>()
        .join("\n")
}

/// 开始盯一个终端，返回盯梢 id。规则由调用方先校验。
pub fn start(
    terminals: Arc<TerminalSessionManager>,
    shell_id: String,
    rules: TerminalTriggerRules,
) -> String {
    start_as(terminals, shell_id, rules, WatchOwner::Gui)
}

/// 同 [`start`]，记下发起方（终端版专注 runner 用 [`WatchOwner::Runner`]）。事件全走宿主事件口。
pub fn start_as(
    terminals: Arc<TerminalSessionManager>,
    shell_id: String,
    rules: TerminalTriggerRules,
    owner: WatchOwner,
) -> String {
    let (watch_id, stop) = watch::register_as(owner);
    let run_id = watch_id.clone();
    crate::runtime::spawn_background(async move {
        let (reason, message) = run(&terminals, &run_id, &shell_id, &rules, &stop).await;
        watch::finish(run_id, reason, message);
    });
    watch_id
}

async fn run(
    terminals: &TerminalSessionManager,
    watch_id: &str,
    shell_id: &str,
    rules: &TerminalTriggerRules,
    stop: &AtomicBool,
) -> (FocusStopReason, String) {
    let gone = || (FocusStopReason::TargetGone, "这个终端已经关闭了".to_owned());
    let Ok(initial) = terminals.read(shell_id).await else {
        return gone();
    };
    let mut cursor = initial.cursor;
    let mut detector = KeywordDetector::new(&rules.keywords, &rules.ignore);
    let mut last_emit: Option<Instant> = None;
    loop {
        if stop.load(Ordering::SeqCst) {
            return (FocusStopReason::Requested, String::new());
        }
        let Ok(result) = terminals.wait(shell_id, POLL_SECS, None, cursor).await else {
            return gone();
        };
        if result.cursor > cursor {
            cursor = result.cursor;
            let keyword_hit = detector.feed(&result.output_delta);
            let failed_code = result
                .command_exit_code
                .filter(|code| rules.exit_code && *code != 0);
            let code_source = match failed_code {
                Some(_) => terminals.finished_command(shell_id).await,
                None => None,
            }
            .map(|done| done.code_source());
            let payload = match (failed_code, keyword_hit) {
                (Some(code), _) => Some(FocusTerminalTriggerPayload {
                    watch_id: watch_id.to_owned(),
                    shell_id: shell_id.to_owned(),
                    reason: FocusTerminalTriggerReason::ExitCode,
                    keyword: None,
                    exit_code: Some(code),
                    code_source,
                    line: String::new(),
                }),
                (None, Some((keyword, line))) => Some(FocusTerminalTriggerPayload {
                    watch_id: watch_id.to_owned(),
                    shell_id: shell_id.to_owned(),
                    reason: FocusTerminalTriggerReason::Keyword,
                    keyword: Some(keyword),
                    exit_code: None,
                    code_source: None,
                    line: redact_sensitive(line),
                }),
                (None, None) => None,
            };
            let throttled = last_emit.is_some_and(|at| at.elapsed() < MIN_EMIT_GAP);
            if let Some(payload) = payload.filter(|_| !throttled) {
                last_emit = Some(Instant::now());
                if let Err(error) = crate::host::emit(ipc_events::FOCUS_TERMINAL_TRIGGER, payload) {
                    tracing::warn!(%error, "focus terminal watch could not emit a trigger");
                }
            }
        }
        if result.completed {
            return (FocusStopReason::TargetGone, "这个终端已经结束了".to_owned());
        }
    }
}

#[cfg(test)]
#[path = "terminal_watch/tests.rs"]
mod tests;
