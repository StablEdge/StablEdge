//! Q196 反证：一次性放行只能由本人经宿主命令 `issue_escalation_decide` 发放。
//! Agent（`/secure/issue`）、插件窗口、外部渠道 / 同步回执、sidecar 都没有发放入口；终端桥
//! （回环口令本机进程都读得到，不算本人亲手操作）只能驳回，走 `issue_todo_core::escalation_deny`。

use crate::security::server::routes::issue::IssueRequest;
use std::path::{Path, PathBuf};

const COMMAND: &str = "issue_escalation_decide";
const DECIDE_CALL: &str = "decide_escalation(";
const GRANT_CALL: &str = "one_shot::grant(";
/// 能带 `approve: true` 进审批体的 core 入口（90ac0f692 起审批体挪进 `issue_todo_core`）。
/// 只数带路径的调用点，定义本身（泛型签名）不算；终端桥连这个名字都不许出现（含 `use` 导入）。
const CORE_DECIDE: &str = "escalation_decide";
const CORE_DECIDE_CALL: &str = "::escalation_decide(";
const CORE_DENY_CALL: &str = "::escalation_deny(";

fn src_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

fn files_under(dir: &Path, ext: &str, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            files_under(&path, ext, out);
        } else if path.extension().is_some_and(|e| e == ext) {
            out.push(path);
        }
    }
}

/// 生产代码（不含测试文件）里出现 `needle` 的文件，路径用 `/` 相对 `src`。
fn production_hits(needle: &str) -> Vec<String> {
    let root = src_root();
    let mut files = Vec::new();
    files_under(&root, "rs", &mut files);
    let mut hits: Vec<String> = files
        .into_iter()
        .filter(|path| !path.components().any(|c| c.as_os_str() == "tests"))
        .filter(|path| !path.to_string_lossy().ends_with("_tests.rs"))
        .filter(|path| std::fs::read_to_string(path).is_ok_and(|text| text.contains(needle)))
        .map(|path| {
            let rel = path.strip_prefix(&root).unwrap_or(&path).to_string_lossy();
            rel.replace('\\', "/")
        })
        .collect();
    hits.sort();
    hits
}

#[test]
fn only_host_command_reaches_decide_and_grant() {
    assert_eq!(
        production_hits(DECIDE_CALL),
        vec!["commands/issue_todo_core.rs", "issues/review.rs"],
        "decide_escalation 只经 issue_todo_core 的审批体调"
    );
    assert_eq!(
        production_hits(CORE_DECIDE_CALL),
        vec!["commands/issue_store/command.rs"],
        "能批准的 core 入口只有宿主命令 issue_escalation_decide 调"
    );
    assert_eq!(
        production_hits(GRANT_CALL),
        vec!["issues/review.rs"],
        "只有 decide_escalation 发放一次性放行"
    );
}

/// 终端桥只能驳回：不碰能批准的入口、审批体和发放，只调 `escalation_deny`（它把 `approve` 写死为 `false`）。
#[test]
fn terminal_bridge_can_only_deny() {
    let root = src_root();
    let mut files = Vec::new();
    files_under(&root.join("tui_bridge"), "rs", &mut files);
    for file in &files {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        for needle in [COMMAND, CORE_DECIDE, DECIDE_CALL, GRANT_CALL] {
            assert!(!text.contains(needle), "{} 含 {needle}", file.display());
        }
    }
    assert_eq!(
        production_hits(CORE_DENY_CALL),
        vec!["tui_bridge/manage/issues/tasks.rs"],
        "只驳回的 core 入口只有终端桥调"
    );
    let core = std::fs::read_to_string(root.join("commands/issue_todo_core.rs")).unwrap();
    assert!(core.contains("decide(host, token, id, false)"));
}

#[cfg(feature = "gui")]
#[test]
fn plugin_windows_cannot_call_the_decide_command() {
    use crate::plugin::window::guard::{allows, PLUGIN_WINDOW_SHELL_COMMANDS};
    assert!(!PLUGIN_WINDOW_SHELL_COMMANDS.contains(&COMMAND));
    assert!(!allows("plugin-window-1-1", COMMAND));
    assert!(!allows("plugin-web-1-1", COMMAND));
}

/// Agent 的 `/secure/issue` 没有审批动作；外部渠道、同步、移动端、CLI、sidecar 都不碰审批命令。
#[test]
fn agent_channels_and_sidecar_have_no_approval_entry() {
    for raw in [
        r#"{"thread_id":"t","action":"escalation_decide","issue_id":"k","approve":true}"#,
        r#"{"thread_id":"t","action":"decide_escalation","issue_id":"k","approve":true}"#,
        r#"{"thread_id":"t","action":"approve","issue_id":"k"}"#,
        r#"{"thread_id":"t","action":"one_shot","issue_id":"k"}"#,
    ] {
        assert!(serde_json::from_str::<IssueRequest>(raw).is_err(), "{raw}");
    }
    let root = src_root();
    let mut files = vec![
        root.join("security/server/mod.rs"),
        root.join("security/server/routes/issue.rs"),
        root.join("channel/cli_call.rs"),
    ];
    for dir in ["mobile", "issues/intake", "issues/sync", "channel"] {
        files_under(&root.join(dir), "rs", &mut files);
    }
    for file in &files {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        for needle in [COMMAND, DECIDE_CALL, GRANT_CALL] {
            assert!(!text.contains(needle), "{} 含 {needle}", file.display());
        }
    }
    let mut sidecar = Vec::new();
    files_under(&root.join("../../python/app"), "py", &mut sidecar);
    for file in &sidecar {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        assert!(!text.contains(COMMAND), "{}", file.display());
    }
}
