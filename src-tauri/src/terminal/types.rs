//! Terminal session 跨进程数据形状。
//!
//! 同一组类型被两条路径消费：
//! - Security Gateway 路由（agent 经 `RustSecurityProxy` 走 JSON）；
//! - Tauri command（前端面板经 specta 生成 TS 类型）。
//!
//! 因此同时派生 `Serialize`/`Deserialize`（serde JSON）与 `specta::Type`
//! （前端类型真相源）。

use serde::{Deserialize, Serialize};

/// session 的创建方。决定权限边界（见 manager 的 write/kill 校验）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TerminalOwner {
    /// agent 经 `shell_execute(mode="persistent")` 创建。
    Agent,
    /// 用户经前端工作区手动创建。
    User,
}

/// session 后端类型：本地 PTY（`backend_local`）或 SSH channel（`backend_ssh`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TerminalKind {
    Local,
    /// SSH 远端会话：激活 SSH 远程项目时用户新建终端落远端 shell。
    Ssh,
}

/// 本地 shell 具体实现。Windows 支持 PowerShell 与 CMD；非 Windows 默认 Bash。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TerminalShellKind {
    PowerShell,
    Cmd,
    Bash,
}

impl TerminalShellKind {
    pub fn default_for_platform() -> Self {
        if cfg!(target_os = "windows") {
            TerminalShellKind::PowerShell
        } else {
            TerminalShellKind::Bash
        }
    }

    /// 解析 UI 偏好 / agent 请求里的 shell 字符串（与 serde `snake_case` 对齐）。
    /// 未知值返回 `None`，由调用方回退到默认。
    pub fn from_pref_str(s: &str) -> Option<Self> {
        match s.trim() {
            "power_shell" | "powershell" => Some(TerminalShellKind::PowerShell),
            "cmd" => Some(TerminalShellKind::Cmd),
            "bash" => Some(TerminalShellKind::Bash),
            _ => None,
        }
    }
}

/// session 运行状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TerminalStatus {
    /// 进程存活中。
    Running,
    /// 进程正常退出（带 exit code）。
    Exited,
    /// 被 kill 终止。
    Killed,
    /// 启动失败 / IO 错误。
    Failed,
}

impl TerminalStatus {
    /// 是否已结束（非 Running）。
    pub fn is_terminal(self) -> bool {
        !matches!(self, TerminalStatus::Running)
    }
}

/// session 元信息（列表 / 创建返回）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct TerminalSessionInfo {
    pub shell_id: String,
    pub owner: TerminalOwner,
    /// Agent 常驻会话所属的对话；用户终端与尚未绑定的会话为 None。
    #[serde(default)]
    pub thread_id: Option<String>,
    pub kind: TerminalKind,
    pub shell: TerminalShellKind,
    pub status: TerminalStatus,
    /// 创建该 session 的首条命令（展示用，已截断）。
    pub command: String,
    pub cwd: String,
    /// 创建时间（Unix 毫秒）。
    pub created_at_ms: i64,
    pub exit_code: Option<i32>,
    /// shell 子进程 PID（PTY 后端可用时填充；进程结束后保留末值供诊断）。
    pub process_id: Option<u32>,
    /// 工作区内日志文件绝对路径。
    pub log_path: String,
}

/// read 返回：当前状态 + 输出尾部。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct TerminalReadResult {
    pub shell_id: String,
    pub status: TerminalStatus,
    pub exit_code: Option<i32>,
    /// 解码后的输出尾部（最多 `READ_TAIL_MAX_BYTES`）。
    pub output: String,
    /// 累计写入字节游标（用于增量 wait）。
    pub cursor: u64,
    /// 是否因尾部上限丢弃了更早的输出。
    pub truncated: bool,
}

/// read_chunk 返回：从 `from_cursor` 起的**原始字节**增量（base64），供前端
/// xterm.js 终端模拟器消费。区别于 `TerminalReadResult`：后者把字节解码成
/// 字符串供 agent / 旧面板阅读，会丢失 ANSI 控制序列的字节精度；本结构保留
/// 原始字节，由前端终端模拟器解析 ANSI / UTF-8。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct TerminalChunk {
    pub shell_id: String,
    pub status: TerminalStatus,
    pub exit_code: Option<i32>,
    /// 从 `from_cursor` 起的新增原始字节（base64 标准编码）。
    pub data_base64: String,
    /// 累计写入字节游标（下次增量的起点）。
    pub cursor: u64,
    /// `from_cursor` 早于缓冲起点，部分历史已被环形缓冲丢弃。
    pub truncated: bool,
}

/// wait 返回：阻塞结束后的增量输出 + 终止 / 匹配判定。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct TerminalWaitResult {
    pub shell_id: String,
    pub status: TerminalStatus,
    pub exit_code: Option<i32>,
    /// 相对调用方传入 `from_cursor` 的新增输出（已截断到尾部上限）。
    pub output_delta: String,
    pub cursor: u64,
    /// 进程是否已结束。
    pub completed: bool,
    /// 是否命中传入的 `pattern`（未传 pattern 时恒为 false）。
    pub matched: bool,
    /// 常驻 shell 里的命令是否已跑完（据 Shell Integration 的结束标记，进程本身不退出）。
    pub command_done: bool,
    /// 命令跑完时的退出码；未跑完或 shell 不输出标记时为 None。
    pub command_exit_code: Option<i32>,
    /// 该会话能否识别命令结束（CMD、自定义 shell 命令行、SSH 会话不能）。
    pub command_done_supported: bool,
    /// 请求带 `wake_on_failure` 时，因新输出出现失败迹象而提前返回的那一行（已限长）；其余情况为 None
    /// 且不序列化（回包与以前逐字节一致）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_line: Option<String>,
}

/// wait 在什么情况下返回（超时与进程退出总会返回）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalWaitUntil {
    /// 有新输出（或命中 pattern）就返回。
    Output,
    /// 等当前命令跑完；会话识别不了命令结束时立即返回并标明不支持。
    CommandDone,
}
