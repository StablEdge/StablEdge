//! 终端命令「怎么结束的」（ShellOutcome）的跨进程字符串：宿主 HTTP 回执里的 `outcome`
//! 字段取值、sidecar 写进工具结果的 `[shell_end …]` 行的键与取值，前端据此出徽标。
//!
//! 真源在这里，经 `codegen_ipc` 生成 `SHELL_END_*`（TS）与 `SHELL_END_*_*`（Python），
//! 三端不再各写一份。枚举本体见 `crate::terminal::outcome`，其 serde 取值由单测锁成与这里一致。

/// 结束原因（`ShellEndReason` 的 serde 取值）。
pub mod reasons {
    /// 进程自己退出，code 有效。
    pub const EXITED: &str = "exited";
    /// 到超时被宿主回收（oneshot 含 SSH）。
    pub const TIMEOUT: &str = "timeout";
    /// 进程没起来。
    pub const SPAWN_FAILED: &str = "spawn_failed";
    /// 被 kill：agent / 用户 / 会话回收。
    pub const KILLED: &str = "killed";
    /// 用户点了 ✕ 取消等待。
    pub const CANCELLED: &str = "cancelled";
    /// 等待被应用退出、重启等打断，命令是否跑完未知。
    pub const INTERRUPTED: &str = "interrupted";
    /// 常驻会话里的命令跑完回到提示符，shell 进程还活着。
    pub const COMMAND_DONE: &str = "command_done";
    /// wait 命中 pattern。
    pub const PATTERN_MATCHED: &str = "pattern_matched";
    /// 到点仍在运行（含常驻会话刚创建）。
    pub const STILL_RUNNING: &str = "still_running";

    pub const ALL: &[(&str, &str)] = &[
        ("EXITED", EXITED),
        ("TIMEOUT", TIMEOUT),
        ("SPAWN_FAILED", SPAWN_FAILED),
        ("KILLED", KILLED),
        ("CANCELLED", CANCELLED),
        ("INTERRUPTED", INTERRUPTED),
        ("COMMAND_DONE", COMMAND_DONE),
        ("PATTERN_MATCHED", PATTERN_MATCHED),
        ("STILL_RUNNING", STILL_RUNNING),
    ];
}

/// 退出码从哪来（`CodeSource` 的 serde 取值）。
pub mod code_sources {
    /// 真实的进程退出码。
    pub const PROCESS: &str = "process";
    /// 常驻会话 Shell Integration 的命令结束标记。
    pub const SHELL_INTEGRATION: &str = "shell_integration";
    /// PowerShell 折叠过：1 只表示「最后一条语句失败」，不是原生程序的真实码。
    pub const COLLAPSED: &str = "collapsed";
    /// 拿不到（被信号结束、超时、仍在运行等）。
    pub const UNAVAILABLE: &str = "unavailable";

    pub const ALL: &[(&str, &str)] = &[
        ("PROCESS", PROCESS),
        ("SHELL_INTEGRATION", SHELL_INTEGRATION),
        ("COLLAPSED", COLLAPSED),
        ("UNAVAILABLE", UNAVAILABLE),
    ];
}

/// 退出码非零但多半不是「工具坏了」时的说明（`ShellEndHint` 的 serde 取值）。
pub mod hints {
    /// grep / rg / findstr / Select-String 没搜到（返回 1）。
    pub const NO_MATCH: &str = "no_match";
    /// `--check` / `--exit-code` / `--quiet` 一类：返回 1 表示有差异。
    pub const HAS_DIFF: &str = "has_diff";
    /// CMD 的 `a & b`：退出码只反映最后一段。
    pub const CMD_CHAIN: &str = "cmd_chain";
    /// PowerShell 脚本以不带码的 `exit` 结束，退出码记 0，但此前的原生命令失败了（同时置疑似失败）。
    pub const BARE_EXIT: &str = "bare_exit";
    /// PowerShell 最后一条语句成功、退出码记 0，但此前的原生命令返回了非零码（只是说明，不判失败）。
    pub const NATIVE_MASKED: &str = "native_masked";
    /// PowerShell：Agent 的 cd 失败停下了本行，后续命令未执行（退出码 1 是真实的）。
    pub const CD_FAILED: &str = "cd_failed";

    pub const ALL: &[(&str, &str)] = &[
        ("NO_MATCH", NO_MATCH),
        ("HAS_DIFF", HAS_DIFF),
        ("CMD_CHAIN", CMD_CHAIN),
        ("BARE_EXIT", BARE_EXIT),
        ("NATIVE_MASKED", NATIVE_MASKED),
        ("CD_FAILED", CD_FAILED),
    ];
}

/// `[shell_end …]` 行的标签、键名与特殊值。`outcome` JSON 字段名与键名相同。
pub mod line {
    /// 行首标签：`[shell_end reason=… …]`。
    pub const TAG: &str = "shell_end";
    pub const REASON: &str = "reason";
    pub const CODE: &str = "code";
    pub const CODE_SOURCE: &str = "code_source";
    pub const WAIT_SECS: &str = "wait_secs";
    pub const SUSPECTED_FAILURE: &str = "suspected_failure";
    pub const HINT: &str = "hint";
    /// `hint=bare_exit` / `native_masked` 时，被掩盖的原生命令退出码。
    pub const LAST_NATIVE_CODE: &str = "last_native_code";
    /// 最后一个键：取值可能含空格，取到行尾的 `]` 为止。
    pub const PATTERN: &str = "pattern";
    /// 没有退出码时 `code=` 的取值。
    pub const NONE: &str = "none";
    /// 布尔键为真时的取值（假时整个键不写）。
    pub const TRUE: &str = "1";
    /// `outcome` 本身在宿主 HTTP 回执里的字段名。
    pub const OUTCOME_FIELD: &str = "outcome";
    /// sidecar `tool_result` SSE 帧里结构化 outcome 的字段名（与宿主 outcome 同形，可选）。
    pub const FRAME_FIELD: &str = "shell_outcome";

    pub const ALL: &[(&str, &str)] = &[
        ("TAG", TAG),
        ("REASON", REASON),
        ("CODE", CODE),
        ("CODE_SOURCE", CODE_SOURCE),
        ("WAIT_SECS", WAIT_SECS),
        ("SUSPECTED_FAILURE", SUSPECTED_FAILURE),
        ("HINT", HINT),
        ("LAST_NATIVE_CODE", LAST_NATIVE_CODE),
        ("PATTERN", PATTERN),
        ("NONE", NONE),
        ("TRUE", TRUE),
        ("OUTCOME_FIELD", OUTCOME_FIELD),
        ("FRAME_FIELD", FRAME_FIELD),
    ];
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_snake_case_and_unique() {
        for table in [reasons::ALL, code_sources::ALL, hints::ALL] {
            let mut seen = std::collections::HashSet::new();
            for &(name, value) in table {
                assert!(
                    value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                    "{name} must be snake_case, got {value}"
                );
                assert!(seen.insert(value), "duplicate value {value}");
            }
        }
    }
}
