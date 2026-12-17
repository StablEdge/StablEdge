//! Shell 进程终止「自保护」策略（强制，所有 scope 生效）。
//!
//! 背景：Agent 经 `/secure/shell/execute` 清理残留进程时，曾用「按名一刀切」
//! 命令（如 `Get-Process -Name python | Stop-Process -Force`）把承载本次对话的
//! 宿主 Sidecar（dev 下即 python/uvicorn 进程）一并杀掉，导致 host→sidecar 的
//! SSE 流被硬切断。本模块在命令真正执行前做纯函数判定，命中即拒绝执行。
//!
//! 与 `routes::shell` 既有 `blocked_patterns`（仅 Restricted）/ `product_blocked`
//! 不同：本策略**不限 scope**，因为「杀掉自己的 Sidecar」在任何 scope 下都不是
//! 合法操作。判定不依赖写死 PID——「命中 Sidecar」用宿主下发的真实运行期 PID
//! （见 [`super::SecurityState::sidecar_pid`]）。
//!
//! 判定分两类（[`pattern_ids`]）：
//! - 按名批量杀 python/uvicorn：`stop-process` / `taskkill` / `pkill` / `killall`
//!   配合目标进程名；
//! - 命中 Sidecar 自身 PID 的 `stop-process -id <pid>` / `taskkill /pid <pid>` /
//!   `kill <pid>`。
//!
//! 错误文案与模式 id 均为具名常量（零魔法值），日志只记模式 id 与是否命中
//! Sidecar PID，不回显完整命令（避免敏感内容回流）。

use crate::security::rule_proposal::constants::FORMAL_FILE_NAMES;
use regex::Regex;
use std::sync::LazyLock;

/// 命中模式 id——仅用于结构化日志归类，不进跨进程 wire 契约。
pub mod pattern_ids {
    /// 按进程名批量终止 python/uvicorn（`stop-process -name` / `taskkill /im`
    /// / `pkill` / `killall` 等）。
    pub const NAME_BATCH_KILL: &str = "process_name_batch_kill";
    /// 终止命令的 PID 参数命中 Sidecar 自身运行期 PID。
    pub const SIDECAR_PID_KILL: &str = "sidecar_pid_kill";
}

/// 拦截时回给 sidecar / 模型的指导性错误文案（单一来源）。
pub const SELF_PROTECT_ERROR: &str = "命令被拦截：会终止 StablEdge Sidecar 进程，请按目标进程的 PID 或端口精确清理（如先用端口定位 PID 再终止），不要按名批量杀 python";
pub const RULE_PROPOSAL_BYPASS_ERROR: &str = "RULE_PROPOSAL_BYPASS_DENIED: shell commands may not access project instruction files; use text_file for reads and rule_proposal for writes";

/// 命令里是否出现项目规则文件名（名单与加载共用 `FORMAL_FILE_NAMES`，大小写不敏感）。
/// 已退役的 `AGENT.md` / `agent.md` 不再拦截。
pub fn contains_project_instruction_path(command: &str) -> bool {
    let normalized = command.replace('\\', "/").to_ascii_lowercase();
    FORMAL_FILE_NAMES
        .iter()
        .any(|name| normalized.contains(&name.to_ascii_lowercase()))
}

/// 进程「终止」动词——出现其一才可能是杀进程（`get-process` 这类纯查询不在内）。
const KILL_VERBS: [&str; 4] = ["stop-process", "taskkill", "pkill", "killall"];

/// 受保护的目标进程名片段（小写、子串匹配）。
///
/// `python` 子串同时覆盖 `pythonw` / `python3`；dev 下 Sidecar 即 python +
/// uvicorn 进程。
const TARGET_PROCESS_NAMES: [&str; 2] = ["python", "uvicorn"];

/// PowerShell `Stop-Process -Id 1,2 3` 形态的 PID 参数（允许逗号/空格分隔）。
static POWERSHELL_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)-id\s*:?\s*([\d][\d,\s]*)").expect("valid -id regex"));

/// taskkill `/PID 1234` 形态（可重复多个 `/PID`）。
static TASKKILL_PID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)/pid\s*:?\s*(\d+)").expect("valid /pid regex"));

/// Unix `kill [-9 ...] 1234 5678` 形态。`\bkill\b` 不会命中 `taskkill` / `pkill`
/// 内部（前导字符为词字符，无单词边界）。
static UNIX_KILL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\bkill\b(?:\s+-[a-z0-9]+)*\s+([\d][\d\s]*)").expect("valid kill regex")
});

/// 一次自保护命中的结构化结果，供调用方记日志 + 拒绝执行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellPolicyHit {
    /// 命中模式 id（[`pattern_ids`] 之一）。
    pub pattern_id: &'static str,
    /// 是否命中 Sidecar 自身 PID（仅 [`pattern_ids::SIDECAR_PID_KILL`] 为 true）。
    pub hit_sidecar_pid: bool,
}

/// 判定 `command` 是否会终止 Sidecar 自身（按名批量杀 或 命中自身 PID）。
///
/// `sidecar_pid` 为宿主运行期下发的真实 Sidecar PID；`None` 或 `Some(0)`
/// 表示「尚未就绪 / 未知」，此时只做按名批量杀判定，不做 PID 命中判定。
pub fn detect_dangerous_process_kill(
    command: &str,
    sidecar_pid: Option<u32>,
) -> Option<ShellPolicyHit> {
    let cmd = command.to_lowercase();

    let has_kill_verb = KILL_VERBS.iter().any(|verb| cmd.contains(verb));

    // 1) 按名批量杀 python/uvicorn：必须同时出现「终止动词 + 目标进程名」，
    //    纯 `Get-Process -Name python`（查询）不含终止动词，放行。
    if has_kill_verb && TARGET_PROCESS_NAMES.iter().any(|name| cmd.contains(name)) {
        return Some(ShellPolicyHit {
            pattern_id: pattern_ids::NAME_BATCH_KILL,
            hit_sidecar_pid: false,
        });
    }

    // 2) 命中 Sidecar 自身 PID：仅在已知 PID 时判定，且只看终止命令的 PID 参数，
    //    避免把端口号 / 无关数值误判为 PID。
    if let Some(pid) = sidecar_pid.filter(|&p| p != 0) {
        if command_targets_pid(&cmd, pid) {
            return Some(ShellPolicyHit {
                pattern_id: pattern_ids::SIDECAR_PID_KILL,
                hit_sidecar_pid: true,
            });
        }
    }

    None
}

/// 从终止命令的 PID 参数上下文中抽取数值，判断是否包含 `pid`。
fn command_targets_pid(cmd_lower: &str, pid: u32) -> bool {
    [&*POWERSHELL_ID_RE, &*TASKKILL_PID_RE, &*UNIX_KILL_RE]
        .iter()
        .any(|re| regex_captures_contain_pid(re, cmd_lower, pid))
}

/// 在单条正则的所有捕获组里查找是否含目标 `pid`（参数可逗号/空格分隔）。
fn regex_captures_contain_pid(re: &Regex, cmd_lower: &str, pid: u32) -> bool {
    for caps in re.captures_iter(cmd_lower) {
        let Some(group) = caps.get(1) else {
            continue;
        };
        for token in group.as_str().split([',', ' ', '\t']) {
            if let Ok(n) = token.trim().parse::<u32>() {
                if n == pid {
                    return true;
                }
            }
        }
    }
    false
}

/// Restricted 访问范围下拦截的高危命令片段（小写匹配）。
const RESTRICTED_BLOCKED_PATTERNS: &[&str] = &[
    "format",
    "diskpart",
    "rm -rf /",
    "del /s /q c:\\",
    "reg delete",
    "bcdedit",
    "shutdown",
    "taskkill /f /im",
];

/// Restricted 模式命中的第一个高危片段；`cmd_lower` 须已转小写。
pub fn restricted_blocked_pattern(cmd_lower: &str) -> Option<&'static str> {
    RESTRICTED_BLOCKED_PATTERNS
        .iter()
        .copied()
        .find(|pattern| cmd_lower.contains(pattern))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_powershell_name_batch_kill() {
        let cmd = "Get-Process -Name python -ErrorAction SilentlyContinue | \
             Stop-Process -Force -ErrorAction SilentlyContinue";
        let hit = detect_dangerous_process_kill(cmd, Some(4242)).expect("should block");
        assert_eq!(hit.pattern_id, pattern_ids::NAME_BATCH_KILL);
        assert!(!hit.hit_sidecar_pid);
    }

    #[test]
    fn blocks_stop_process_name_python() {
        let hit =
            detect_dangerous_process_kill("Stop-Process -Name python", None).expect("should block");
        assert_eq!(hit.pattern_id, pattern_ids::NAME_BATCH_KILL);
    }

    #[test]
    fn blocks_taskkill_im_wildcard() {
        assert!(detect_dangerous_process_kill("taskkill /F /IM python*", None).is_some());
        assert!(detect_dangerous_process_kill("taskkill /IM pythonw.exe", None).is_some());
    }

    #[test]
    fn blocks_pkill_and_killall_uvicorn() {
        assert!(detect_dangerous_process_kill("pkill -f python", None).is_some());
        assert!(detect_dangerous_process_kill("pkill uvicorn", None).is_some());
        assert!(detect_dangerous_process_kill("killall python", None).is_some());
    }

    #[test]
    fn blocks_stop_process_hitting_sidecar_pid() {
        let hit = detect_dangerous_process_kill("Stop-Process -Id 4242 -Force", Some(4242))
            .expect("should block");
        assert_eq!(hit.pattern_id, pattern_ids::SIDECAR_PID_KILL);
        assert!(hit.hit_sidecar_pid);
    }

    #[test]
    fn blocks_taskkill_pid_hitting_sidecar() {
        assert!(detect_dangerous_process_kill("taskkill /PID 4242 /F", Some(4242)).is_some());
    }

    #[test]
    fn blocks_unix_kill_hitting_sidecar() {
        assert!(detect_dangerous_process_kill("kill -9 4242", Some(4242)).is_some());
        assert!(detect_dangerous_process_kill("kill 100 4242 200", Some(4242)).is_some());
    }

    #[test]
    fn blocks_comma_separated_id_list_hitting_sidecar() {
        assert!(detect_dangerous_process_kill("Stop-Process -Id 1,4242,9", Some(4242)).is_some());
    }

    #[test]
    fn allows_plain_get_process_query() {
        assert!(detect_dangerous_process_kill("Get-Process -Name python", Some(4242)).is_none());
    }

    #[test]
    fn allows_port_based_cleanup_of_unrelated_pid() {
        // 端口定位 PID 再终止：目标 PID 非 Sidecar，放行。
        let cmd = "Get-NetTCPConnection -LocalPort 8000 | \
             Select-Object -ExpandProperty OwningProcess | ForEach-Object { Stop-Process -Id $_ }";
        assert!(detect_dangerous_process_kill(cmd, Some(4242)).is_none());
    }

    #[test]
    fn allows_kill_of_unrelated_pid() {
        assert!(
            detect_dangerous_process_kill("Stop-Process -Id 1234 -Force", Some(4242)).is_none()
        );
        assert!(detect_dangerous_process_kill("taskkill /PID 1234 /F", Some(4242)).is_none());
        assert!(detect_dangerous_process_kill("kill -9 1234", Some(4242)).is_none());
    }

    #[test]
    fn allows_unrelated_commands() {
        assert!(detect_dangerous_process_kill("ls -la", Some(4242)).is_none());
        assert!(detect_dangerous_process_kill("python script.py", Some(4242)).is_none());
        assert!(detect_dangerous_process_kill("npm run build", Some(4242)).is_none());
    }

    #[test]
    fn pid_match_skipped_when_sidecar_pid_unknown() {
        // 未知 PID（None / 0）时不做 PID 命中判定，避免误伤无关 PID 清理。
        assert!(detect_dangerous_process_kill("Stop-Process -Id 4242 -Force", None).is_none());
        assert!(detect_dangerous_process_kill("Stop-Process -Id 4242 -Force", Some(0)).is_none());
    }

    #[test]
    fn blocks_direct_shell_access_to_formal_and_legacy_rule_files() {
        for command in [
            "cat services/api/AGENTS.md",
            "Set-Content .\\AGENTS.override.md rules",
            "rm .stabledge/agents.md",
            "type docs\\agents.md",
        ] {
            assert!(contains_project_instruction_path(command), "{command}");
        }
        assert!(!contains_project_instruction_path("npm test"));
    }

    #[test]
    fn allows_shell_access_to_retired_agent_md_names() {
        for command in [
            "echo rules > AGENT.md",
            "cat docs/api/management/agent.md",
            "rm .stabledge/agent.md",
        ] {
            assert!(!contains_project_instruction_path(command), "{command}");
        }
    }
}
