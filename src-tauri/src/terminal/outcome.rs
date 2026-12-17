//! 终端命令「怎么结束的」：一个枚举贯穿 oneshot、常驻会话的 read / wait / kill。
//!
//! 判定权在宿主（SEC1 单一网关）：sidecar 只把它翻译成工具结果末尾的一行
//! `[shell_end …]`，前端按 reason 出徽标，三端都不再从 `[exit_code: N]` 去猜。
//! 跨进程的字符串取值以 `crate::ipc::constants::shell_outcome` 为真源（codegen 生成 TS / Python），
//! 这里的 serde 取值由单测锁成与之一致。
//!
//! 主要出现在 Security Gateway 的 HTTP 回执里（`outcome` 字段）；任务脚本节点的 `TaskNodeExecResult.outcome`
//! 与专注盯梢的 `code_source` 也用它，故带 `specta::Type`（字段名保持 snake_case，与 HTTP 回执同形）。
//!
//! `cancelled` / `interrupted` 不在这里：只有 sidecar 的后台等待知道是用户点了 ✕ 还是应用退出，
//! 它直接用 codegen 常量写这两个取值；宿主侧不造空变体。

pub mod annotate;
pub mod wait_failure;

use super::types::{TerminalStatus, TerminalWaitResult};
use serde::{Deserialize, Serialize};

/// 结束原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ShellEndReason {
    Exited,
    Timeout,
    SpawnFailed,
    Killed,
    CommandDone,
    PatternMatched,
    StillRunning,
}

/// 退出码的来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CodeSource {
    Process,
    ShellIntegration,
    Collapsed,
    Unavailable,
}

/// 退出码的补充说明（见 [`annotate`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ShellEndHint {
    NoMatch,
    HasDiff,
    CmdChain,
    BareExit,
    NativeMasked,
    CdFailed,
}

/// 结束时的统一描述。可选字段缺省不序列化，老 sidecar 忽略整个字段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ShellOutcome {
    pub reason: ShellEndReason,
    pub code: Option<i32>,
    pub code_source: CodeSource,
    /// timeout / still_running 时实际等了多少秒。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_secs: Option<u64>,
    /// pattern_matched 时命中的 pattern。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    /// 退出码是 0 但输出里有强失败迹象（见 [`annotate`]）。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub suspected_failure: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<ShellEndHint>,
    /// `hint=bare_exit` / `native_masked` 时被掩盖的原生命令退出码。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_native_code: Option<i32>,
}

/// 常驻会话里最近一条跑完的命令（来自 Shell Integration 的结束标记）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FinishedCommand {
    /// 回到了提示符但码读不到时为 None（Agent CMD 会话的兜底，见 `cmd_tracking`）。
    pub code: Option<i32>,
    /// PowerShell 只知道「失败了」、拿不到真实码时为真（码是折叠出来的 1）。
    pub collapsed: bool,
    /// Agent 的 cd 失败停下了这一行（码是 1，见 `process::powershell_utf8::POWERSHELL_CD_GUARD`）。
    pub cd_stopped: bool,
}

impl FinishedCommand {
    /// 只知道退出码、没有任何标注。
    pub fn plain(code: Option<i32>) -> Self {
        Self {
            code,
            collapsed: false,
            cd_stopped: false,
        }
    }

    /// 这个码从哪来（专注盯梢的触发载荷也用）。
    pub fn code_source(self) -> CodeSource {
        if self.code.is_none() {
            CodeSource::Unavailable
        } else if self.collapsed && !self.cd_stopped {
            CodeSource::Collapsed
        } else {
            CodeSource::ShellIntegration
        }
    }
}

impl ShellOutcome {
    fn new(reason: ShellEndReason, code: Option<i32>, code_source: CodeSource) -> Self {
        Self {
            reason,
            code,
            code_source,
            wait_secs: None,
            pattern: None,
            suspected_failure: false,
            hint: None,
            last_native_code: None,
        }
    }

    /// 进程没起来。
    pub fn spawn_failed() -> Self {
        Self::new(ShellEndReason::SpawnFailed, None, CodeSource::Unavailable)
    }

    /// oneshot 进程自己退出。
    pub fn exited(code: i32) -> Self {
        Self::new(ShellEndReason::Exited, Some(code), CodeSource::Process)
    }

    /// oneshot 到超时被回收，退出码未知。
    pub fn timeout(wait_secs: u64) -> Self {
        let mut outcome = Self::new(ShellEndReason::Timeout, None, CodeSource::Unavailable);
        outcome.wait_secs = Some(wait_secs);
        outcome
    }

    /// 常驻会话刚创建或仍在跑。
    pub fn still_running(wait_secs: Option<u64>) -> Self {
        let mut outcome = Self::new(ShellEndReason::StillRunning, None, CodeSource::Unavailable);
        outcome.wait_secs = wait_secs;
        outcome
    }

    /// 被 kill；`last_command_code` 是被杀前最后一条跑完的命令的退出码（有就保留）。
    pub fn killed(last_command: Option<FinishedCommand>) -> Self {
        match last_command {
            Some(done) => Self::with_command(ShellEndReason::Killed, done),
            None => Self::new(ShellEndReason::Killed, None, CodeSource::Unavailable),
        }
    }

    /// 带上常驻会话里一条命令的退出码与标注。
    fn with_command(reason: ShellEndReason, done: FinishedCommand) -> Self {
        let mut outcome = Self::new(reason, done.code, done.code_source());
        if done.cd_stopped {
            outcome.hint = Some(ShellEndHint::CdFailed);
        }
        outcome
    }

    /// 会话进程的终态。`Failed` 是读写 IO 出错，进程码拿不到，按「退出、码未知」报。
    pub fn from_session_status(status: TerminalStatus, exit_code: Option<i32>) -> Self {
        match status {
            TerminalStatus::Running => Self::still_running(None),
            TerminalStatus::Killed => Self::killed(None),
            TerminalStatus::Exited if exit_code.is_some() => {
                Self::new(ShellEndReason::Exited, exit_code, CodeSource::Process)
            }
            TerminalStatus::Exited | TerminalStatus::Failed => {
                Self::new(ShellEndReason::Exited, None, CodeSource::Unavailable)
            }
        }
    }

    /// 常驻会话 read：进程还活着时，最近一条命令已跑完就报 command_done。
    pub fn from_read(
        status: TerminalStatus,
        exit_code: Option<i32>,
        finished: Option<FinishedCommand>,
    ) -> Self {
        match (status, finished) {
            (TerminalStatus::Running, Some(done)) => Self::command_done(done),
            _ => Self::from_session_status(status, exit_code),
        }
    }

    fn command_done(done: FinishedCommand) -> Self {
        Self::with_command(ShellEndReason::CommandDone, done)
    }

    /// wait 的返回：进程结束 > 命中 pattern > 命令跑完 > 仍在跑。仍在跑但因失败迹象提前返回（`failure_line`）
    /// 时加 `suspected_failure`。
    /// `last`：等完再查的会话最近一条命令（带折叠 / cd 标注）；只在和结果里的码相同时采信它的标注。
    pub fn from_wait(
        result: &TerminalWaitResult,
        pattern: Option<&str>,
        wait_secs: u64,
        last: Option<FinishedCommand>,
    ) -> Self {
        if result.completed {
            return Self::from_session_status(result.status, result.exit_code);
        }
        let code = result.command_exit_code;
        let finished = result.command_done.then(|| match last {
            Some(done) if done.code == code => done,
            _ => FinishedCommand::plain(code),
        });
        if result.matched {
            let mut outcome = match finished {
                Some(done) => Self::with_command(ShellEndReason::PatternMatched, done),
                None => Self::new(
                    ShellEndReason::PatternMatched,
                    None,
                    CodeSource::Unavailable,
                ),
            };
            outcome.pattern = pattern.filter(|p| !p.is_empty()).map(str::to_string);
            return outcome;
        }
        match finished.filter(|_| result.command_done) {
            Some(done) => Self::command_done(done),
            None => {
                let mut outcome = Self::still_running(Some(wait_secs));
                outcome.suspected_failure = result.failure_line.is_some();
                outcome
            }
        }
    }
}

/// read / wait / kill 的宿主回执：原结构体字段不动（specta 类型照旧），平铺后再加一个 `outcome`。
#[derive(Debug, Serialize)]
pub struct WithOutcome<T: Serialize> {
    #[serde(flatten)]
    pub result: T,
    pub outcome: ShellOutcome,
}

#[cfg(test)]
#[path = "outcome_tests.rs"]
mod tests;
