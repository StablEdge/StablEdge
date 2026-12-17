//! 只读文字视图的内容：CLI 详情（`cli.detail`）、MCP 测试结果（`mcp.test`）、日志（`mcp.logs`）。
//! 都是纯函数，单测在 `tests.rs`。宿主给的输出已截断、脱敏，这里只排版。

use serde_json::Value;

use crate::i18n::{t, tf};
use crate::protocol::manage::{strings, Item};

/// 输出内容比小标题多缩进这么多。
const INDENT: &str = "  ";

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool) == Some(true)
}

/// 一段多行输出：小标题加缩进的各行（没有或全是空白就不出）。
fn section(lines: &mut Vec<String>, heading: &str, v: &Value, key: &str) {
    let Some(text) = v
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    else {
        return;
    };
    lines.push(t(heading));
    lines.extend(text.lines().map(|line| format!("{INDENT}{line}")));
}

/// `cli.detail` 的 `{item, probe}`：找没找到、路径、退出码、版本输出、错误输出。
pub fn probe_lines(item: &Item, reply: &Value) -> Vec<String> {
    let probe = &reply["probe"];
    let mut lines = Vec::new();
    if !item.state_text.is_empty() {
        lines.push(item.state_text.clone());
    }
    if flag(probe, "on_demand") {
        lines.push(t("tui:manage.cli.onDemand"));
    }
    if probe.get("found").and_then(Value::as_bool) == Some(false) {
        lines.push(t("tui:manage.cli.notFound"));
    }
    if let Some(path) = probe.get("path").and_then(Value::as_str) {
        lines.push(tf("tui:manage.cli.path", &[("path", path)]));
    }
    if let Some(code) = probe.get("exit_code").and_then(Value::as_i64) {
        lines.push(tf(
            "tui:manage.cli.exitCode",
            &[("code", &code.to_string())],
        ));
    }
    if flag(probe, "probe_failed") {
        lines.push(t("tui:manage.cli.probeFailed"));
    }
    section(&mut lines, "tui:manage.cli.stdout", probe, "stdout_head");
    section(&mut lines, "tui:manage.cli.stderr", probe, "stderr_tail");
    lines
}

/// `mcp.test`：通了说耗时和工具数（有协议版本再说一行），不通说宿主给的原因。
pub fn test_lines(reply: &Value) -> Vec<String> {
    if !flag(reply, "ok") {
        let message = reply["error"]["message"].as_str().unwrap_or_default();
        return vec![tf("tui:manage.test.failed", &[("message", message)])];
    }
    let ms = reply["elapsed_ms"].as_u64().unwrap_or_default().to_string();
    let tools = reply["tool_count"].as_u64().unwrap_or_default().to_string();
    let mut lines = vec![tf("tui:manage.test.ok", &[("ms", &ms), ("tools", &tools)])];
    if let Some(version) = reply["protocol_version"].as_str() {
        lines.push(tf("tui:manage.test.protocol", &[("version", version)]));
    }
    lines
}

/// `mcp.logs` 的 `{lines}`；没有日志时说一句。
pub fn log_lines(reply: &Value) -> Vec<String> {
    let lines = strings(reply, "lines");
    if lines.is_empty() {
        return vec![t("tui:manage.logs.empty")];
    }
    lines
}
