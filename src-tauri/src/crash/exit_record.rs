//! 退出原因记录的数据形状（`exit-history.jsonl` 每行一条，亦为 IPC 返回类型）。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 会话结束 / 会话内异常事件的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExitReason {
    /// 运行时正常退出（未登记更具体的意图，如系统关机前的窗口全关）。
    Normal,
    /// 用户经关闭按钮 / 关闭行为选择退出。
    UserExit,
    /// 用户经托盘菜单「退出」。
    TrayExit,
    /// 应用主动重启（切换账号、重置数据、启动失败页重试、macOS 更新后重启）。
    Relaunch,
    /// 安装更新后重启：Windows 安装器直接结束进程，下次启动按版本变化推断。
    UpdateRestart,
    /// 宿主 panic。
    Panic,
    /// 上次会话没有留下干净退出记录（崩溃、被强杀、断电、系统注销等）。
    Unclean,
    /// 主窗口 WebView 在会话中重新加载。
    WebviewReload,
    /// WebView2 渲染 / 浏览器进程异常结束。
    RendererCrash,
    /// 工作区窗口前端心跳超时没到（渲染主线程卡住），见 `app_lifecycle::renderer_heartbeat`。
    RendererStall,
}

impl ExitReason {
    /// 是否属于异常（设置 › 诊断据此提示「上次异常退出」）。
    pub fn is_abnormal(self) -> bool {
        matches!(
            self,
            Self::Panic
                | Self::Unclean
                | Self::WebviewReload
                | Self::RendererCrash
                | Self::RendererStall
        )
    }
}

/// 记录种类：会话结束只有一条；会话内事件可以有多条。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ExitRecordKind {
    SessionEnd,
    Incident,
}

/// 一条退出 / 事件记录。可选字段缺省为 `null`，老行缺字段时按缺省读回。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ExitRecord {
    pub kind: ExitRecordKind,
    pub reason: ExitReason,
    /// 事件发生时间（RFC 3339 UTC）；未正常结束的会话为下次启动检测到的时间。
    pub at: String,
    /// 会话 id（每次启动生成）。
    pub session: String,
    /// 该会话运行的应用版本。
    pub version: String,
    /// 会话开始时间（RFC 3339 UTC）。
    #[serde(default)]
    pub started_at: Option<String>,
    /// panic 位置 `file:line:col`。
    #[serde(default)]
    pub location: Option<String>,
    /// panic 线程名。
    #[serde(default)]
    pub thread: Option<String>,
    /// 已脱敏、截断的 panic 信息。
    #[serde(default)]
    pub payload: Option<String>,
    /// 补充说明（如渲染进程失败类型、窗口 label）。
    #[serde(default)]
    pub detail: Option<String>,
}

impl ExitRecord {
    /// 只带必填字段的记录；可选字段由调用方按需补。
    pub fn new(
        kind: ExitRecordKind,
        reason: ExitReason,
        at: String,
        session: &str,
        version: &str,
    ) -> Self {
        Self {
            kind,
            reason,
            at,
            session: session.to_string(),
            version: version.to_string(),
            started_at: None,
            location: None,
            thread: None,
            payload: None,
            detail: None,
        }
    }
}

/// 本次会话的启动标记，`session.json`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionMarker {
    pub session: String,
    pub started_at: String,
    pub version: String,
    pub pid: u32,
}

/// 设置 › 诊断读取的「上次会话」状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct LastExitStatus {
    /// 上一次会话的结束记录；首次运行或历史为空时为 `null`。
    pub previous: Option<ExitRecord>,
    /// 上一次会话是否异常结束。
    pub abnormal: bool,
    /// 上一次会话内的异常事件（panic / WebView 重载 / 渲染进程崩溃），按时间先后。
    pub incidents: Vec<ExitRecord>,
}

/// 当前 UTC 时间的 RFC 3339 毫秒串。
pub fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reason_serializes_snake_case_and_classifies() {
        let json = serde_json::to_string(&ExitReason::UpdateRestart).expect("json");
        assert_eq!(json, "\"update_restart\"");
        assert!(ExitReason::Panic.is_abnormal());
        assert!(ExitReason::Unclean.is_abnormal());
        assert!(ExitReason::RendererCrash.is_abnormal());
        assert!(ExitReason::RendererStall.is_abnormal());
        assert_eq!(
            serde_json::to_string(&ExitReason::RendererStall).expect("json"),
            "\"renderer_stall\""
        );
        assert!(!ExitReason::TrayExit.is_abnormal());
        assert!(!ExitReason::Relaunch.is_abnormal());
    }

    #[test]
    fn record_reads_back_lines_missing_optional_fields() {
        let line =
            r#"{"kind":"session_end","reason":"normal","at":"t","session":"s","version":"1"}"#;
        let record: ExitRecord = serde_json::from_str(line).expect("parse");
        assert_eq!(record.reason, ExitReason::Normal);
        assert!(record.location.is_none());
    }
}
