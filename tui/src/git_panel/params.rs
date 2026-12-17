//! 面板里的纯函数：拼公共参数、占用确认、根路径比对、「让 Agent 处理」的消息（都有单测）。

use serde_json::{json, Map, Value};

use super::{Call, Pending};
use crate::i18n::tf;
use crate::protocol::git::{fields, reply, request, values};
use crate::sync_panels::s;

/// 占用说明里最多列几条，多出的只报个数。
const UNITS_SHOWN: usize = 3;
/// 对话 id 只显示前几位。
const THREAD_ID_SHOWN: usize = 16;
/// 列文件时最多列几个。
const FILES_SHOWN: usize = 20;
/// 列表项之间的分隔。
const LIST_SEP: &str = ", ";

/// `{root, workspace?}` 再并上 `extra` 里的字段。
pub fn with_root(root: &str, workspace: Option<&str>, extra: Value) -> Value {
    let mut out = Map::new();
    out.insert(fields::ROOT.to_owned(), Value::from(root));
    if let Some(workspace) = workspace {
        out.insert(fields::WORKSPACE.to_owned(), Value::from(workspace));
    }
    if let Value::Object(extra) = extra {
        out.extend(extra);
    }
    Value::Object(out)
}

/// 字符串数组；形状不对当空。
pub fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 占用条目的一句话：「对话 thread-… / 子代理 …」，多出的报个数。
pub fn units_text(units: &Value) -> String {
    let items = units.as_array().cloned().unwrap_or_default();
    let mut parts: Vec<String> = items
        .iter()
        .take(UNITS_SHOWN)
        .map(|item| {
            let id: String = s(item, reply::THREAD_ID)
                .chars()
                .take(THREAD_ID_SHOWN)
                .collect();
            let key = if s(item, reply::KIND) == values::ACTIVITY_SUBAGENT {
                "tui:git.unit.subagent"
            } else {
                "tui:git.unit.conversation"
            };
            tf(key, &[("id", &id)])
        })
        .collect();
    if items.len() > UNITS_SHOWN {
        let more = (items.len() - UNITS_SHOWN).to_string();
        parts.push(tf("tui:git.unit.more", &[("count", &more)]));
    }
    parts.join(LIST_SEP)
}

/// 宿主回 `GIT_OPS_WORKSPACE_ACTIVE`：同一个调用加上 `confirmed: true`，等用户确认。
pub fn occupied(mut call: Call, units: &Value) -> Pending {
    call.params[fields::CONFIRMED] = Value::Bool(true);
    let text = tf("tui:git.confirmOccupied", &[("units", &units_text(units))]);
    Pending { text, call }
}

/// 破坏性操作：参数加上 `confirm: true`，等用户确认。
pub fn confirm(mut call: Call, text: String) -> Pending {
    call.params[fields::CONFIRM] = Value::Bool(true);
    Pending { text, call }
}

/// 宿主推来的根与面板看的根是不是同一个（不分大小写、不分斜杠方向、不计末尾斜杠）。
pub fn same_root(a: &str, b: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    !a.is_empty() && norm(a) == norm(b)
}

/// 「让 Agent 处理」请求体：有冲突按合并冲突，否则按提交。
pub fn assist_request(conflicts: &[String], files: &[String]) -> Value {
    let (scenario, listed) = if conflicts.is_empty() {
        (values::ASSIST_COMMIT, files)
    } else {
        (values::ASSIST_MERGE_CONFLICT, conflicts)
    };
    json!({
        request::SCENARIO: scenario,
        request::DETAIL: Value::Null,
        request::FILES: listed,
        request::EXTRA: [],
    })
}

/// 把 `GitAssistContext` 拼成一条给 Agent 的消息（放进输入框，用户看过再发）。
pub fn assist_message(context: &Value) -> String {
    let scenario = s(context, reply::SCENARIO);
    let mut lines = vec![crate::sync_panels::label_or_raw(
        "tui:git.assist.scenario.",
        scenario,
    )];
    lines.push(tf(
        "tui:git.assist.root",
        &[("root", s(context, reply::ROOT))],
    ));
    let branch = s(context, reply::BRANCH);
    if !branch.is_empty() {
        lines.push(tf("tui:git.assist.branch", &[("branch", branch)]));
    }
    let merge_title = s(context, reply::MERGE_TITLE);
    if !merge_title.is_empty() {
        lines.push(tf("tui:git.assist.merge", &[("title", merge_title)]));
    }
    for (key, field) in [
        ("tui:git.assist.conflicts", reply::CONFLICTS),
        ("tui:git.assist.files", reply::FILES),
        ("tui:git.assist.remotes", reply::REMOTES),
    ] {
        let items = strings(&context[field]);
        if !items.is_empty() {
            let shown: Vec<&str> = items.iter().take(FILES_SHOWN).map(String::as_str).collect();
            lines.push(tf(key, &[("items", &shown.join(LIST_SEP))]));
        }
    }
    lines.join("\n")
}
