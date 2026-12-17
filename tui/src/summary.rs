//! 工具入参 → 一句人话（设计稿 §2「工具摘要用人话」）。常用工具集中在一张表里，
//! 没配的回落成入参前两项 `key=value`。

use serde_json::Value;

use crate::text::one_line;

/// 摘要最长多少格（再由界面按剩余宽度截）。
const SUMMARY_MAX: usize = 200;
/// 没配摘要的工具显示几项入参。
const FALLBACK_KEYS: usize = 2;
const FALLBACK_VALUE_MAX: usize = 40;

fn s<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// 入参可能是 JSON 字符串，也可能已经是对象。
pub fn parse_input(raw: &Value) -> Value {
    match raw {
        Value::String(text) => serde_json::from_str(text).unwrap_or(Value::String(text.clone())),
        other => other.clone(),
    }
}

/// 工具名 + 入参 → 摘要。
pub fn tool_summary(tool: &str, input: &Value) -> String {
    let text = match tool {
        "text_file" => text_file(input),
        "terminal" | "shell" => match s(input, "action") {
            "wait" => t!("tui:chat.tool.terminalWait"),
            "read" => t!("tui:chat.tool.terminalRead"),
            "write" => t!("tui:chat.tool.terminalWrite", input = s(input, "input")),
            "kill" => t!("tui:chat.tool.terminalKill"),
            _ => s(input, "command").to_owned(),
        },
        "web_search" => t!("tui:chat.tool.webSearch", query = s(input, "query")),
        "fetch_page" => t!("tui:chat.tool.fetchPage", url = s(input, "url")),
        "artifact_report" => t!("tui:chat.tool.artifact", name = base_name(s(input, "path"))),
        "pdf_read" => t!("tui:chat.tool.pdfRead", name = base_name(s(input, "path"))),
        "view_image" => t!("tui:chat.tool.viewImage"),
        "todo_write" => t!("tui:chat.tool.todo"),
        "ask_user" => t!("tui:chat.tool.askUser"),
        "memory" => t!("tui:chat.tool.memory", action = s(input, "action")),
        "skill" => t!(
            "tui:chat.tool.skill",
            name = s(input, "skill_name"),
            action = s(input, "action")
        ),
        "subagent_tool" => t!(
            "tui:chat.tool.subagent",
            name = s(input, "name"),
            title = s(input, "title")
        ),
        "browser" => t!(
            "tui:chat.tool.browser",
            action = s(input, "action"),
            url = s(input, "url")
        ),
        "calculator" => s(input, "expression").to_owned(),
        // 办公室负责人的团队工具（只有团队版有）。
        other => {
            crate::team_gate::team_tool_summary(other, input).unwrap_or_else(|| fallback(input))
        }
    };
    one_line(text.trim(), SUMMARY_MAX)
}

fn text_file(input: &Value) -> String {
    let path = s(input, "path");
    match s(input, "action") {
        "create" => t!("tui:chat.tool.fileCreate", path = path),
        "modify" => t!("tui:chat.tool.fileModify", path = path),
        "search" => t!(
            "tui:chat.tool.fileSearch",
            query = s(input, "query"),
            path = path
        ),
        _ => match input.get("files").and_then(Value::as_array) {
            Some(files) => t!("tui:chat.tool.fileReadMany", count = files.len()),
            None => t!("tui:chat.tool.fileRead", path = path),
        },
    }
}

fn fallback(input: &Value) -> String {
    let Some(map) = input.as_object() else {
        return input.as_str().unwrap_or_default().to_owned();
    };
    map.iter()
        .take(FALLBACK_KEYS)
        .map(|(k, v)| {
            let value = v.as_str().map_or_else(|| v.to_string(), str::to_owned);
            format!("{k}={}", one_line(&value, FALLBACK_VALUE_MAX))
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 工具结果 → 一行：取第一行非空内容。
pub fn result_line(output: &str, max: usize) -> String {
    if let Some(answers) = answers_line(output) {
        return one_line(&answers, max);
    }
    let first = output.lines().map(str::trim).find(|l| !l.is_empty());
    one_line(first.unwrap_or_default(), max)
}

/// 提问类工具的结果（`{"answers": [{selected, other_text, ...}]}`）说成人话，不把 JSON 摆到屏上。
fn answers_line(output: &str) -> Option<String> {
    let value: Value = serde_json::from_str(output.trim()).ok()?;
    let answers = value.get("answers")?.as_array()?;
    let picked: Vec<String> = answers
        .iter()
        .map(|a| {
            let mut parts: Vec<&str> = a
                .get("selected")
                .and_then(Value::as_array)
                .map(|v| v.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            for key in ["other_text", "text", "answer"] {
                if let Some(t) = a.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()) {
                    parts.push(t);
                }
            }
            if parts.is_empty() {
                t!("tui:chat.answers.none")
            } else {
                parts.join(t!("tui:chat.answers.optionSeparator").as_str())
            }
        })
        .collect();
    let joined = picked.join(t!("tui:chat.answers.questionSeparator").as_str());
    Some(t!(
        "tui:chat.answers.summary",
        count = answers.len(),
        answers = joined
    ))
}

/// 「修改」类动作：给审批卡标题用（当前语言）。
pub fn action_label(tool: &str, input: &Value) -> String {
    t!(match (tool, s(input, "action")) {
        ("text_file", "create") => "tui:chat.tool.actionCreate",
        ("text_file", "modify") => "tui:chat.tool.actionModify",
        ("text_file", _) => "tui:chat.tool.actionFile",
        ("terminal" | "shell", _) => "tui:chat.tool.actionCommand",
        ("browser", _) => "tui:chat.tool.actionBrowser",
        _ => "tui:chat.tool.actionTool",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn answers_are_summarised_not_dumped() {
        let out = r#"{"answers":[{"question_id":"a","selected":["甲"]},{"selected":["乙","丙"]},{"other_text":"自己写"}]}"#;
        let q = crate::t!("tui:chat.answers.questionSeparator");
        let o = crate::t!("tui:chat.answers.optionSeparator");
        let answers = format!("甲{q}乙{o}丙{q}自己写");
        let expected = crate::t!("tui:chat.answers.summary", count = 3, answers = answers);
        assert_eq!(result_line(out, 80), expected);
        assert_eq!(result_line("{\"ok\":1}", 80), "{\"ok\":1}");
    }

    #[test]
    fn known_tools_read_like_sentences() {
        let input = json!({"action": "create", "path": "demo/hello.txt"});
        assert_eq!(
            tool_summary("text_file", &input),
            crate::t!("tui:chat.tool.fileCreate", path = "demo/hello.txt")
        );
        assert_eq!(
            tool_summary("terminal", &json!({"command": "npx cspell a.md"})),
            "npx cspell a.md"
        );
        assert_eq!(
            tool_summary("artifact_report", &json!({"path": "d/hello.txt"})),
            crate::t!("tui:chat.tool.artifact", name = "hello.txt")
        );
        assert_eq!(
            tool_summary("other", &json!({"a": "x", "b": 2, "c": 3})),
            "a=x b=2"
        );
        assert_eq!(
            parse_input(&json!("{\"path\":\"a\"}")),
            json!({"path": "a"})
        );
    }
}
