//! 工具调用块（前端 `renderToolBlock.ts`）：`<details><summary>工具名</summary>` 折叠，参数与结果
//! 一律放进动态长度的代码围栏，超长时截断并注明原长。参数能解析成 JSON 时先按结构脱敏再序列化。

use serde_json::Value;

use super::collect::Seg;
use super::constants::{
    keys, PERMISSION_APPROVED, PERMISSION_DENIED, TOOL_ARGS_MAX_CHARS, TOOL_RESULT_MAX_CHARS,
};
use super::redact::{redact_credential_value, redact_credentials};
use super::safe::{escape_html, escape_inline, fenced, js_trim, truncate_chars, truncated_note};
use super::Translate;

const JSON_LANG: &str = "json";
const FALLBACK_TOOL_NAME: &str = "tool";

fn parse_json(text: &str) -> Option<Value> {
    let trimmed = js_trim(text);
    if !trimmed.starts_with(['[', '{']) {
        return None;
    }
    serde_json::from_str(trimmed).ok()
}

/// 脱敏后的文本与围栏语言：JSON 结构化脱敏后按两格缩进重排（同 `JSON.stringify(v, null, 2)`），
/// 否则按文本脱敏。
pub(super) fn redact_tool_text(text: &str) -> (String, &'static str) {
    if let Some(value) = parse_json(text) {
        if let Ok(pretty) = serde_json::to_string_pretty(&redact_credential_value(&value)) {
            return (pretty, JSON_LANG);
        }
    }
    (redact_credentials(text), "")
}

fn fenced_section(label: &str, raw: &str, max: usize, t: Translate<'_>) -> Vec<String> {
    let (text, lang) = redact_tool_text(raw);
    let (cut, original_length) = truncate_chars(&text, max);
    let mut lines = vec![format!("**{label}**"), String::new(), fenced(&cut, lang)];
    if let Some(length) = original_length {
        lines.extend([String::new(), truncated_note(t, length)]);
    }
    lines
}

pub(super) fn render_tool_block(
    call: Option<&Seg>,
    result: Option<&Seg>,
    t: Translate<'_>,
) -> String {
    let name = call
        .and_then(|seg| seg.tool_name.as_deref())
        .or_else(|| result.and_then(|seg| seg.tool_name.as_deref()))
        .unwrap_or(FALLBACK_TOOL_NAME);
    let mut lines = vec![
        "<details>".to_owned(),
        format!(
            "<summary>{}</summary>",
            escape_html(&t(keys::TOOL, &[("name", name)]))
        ),
        String::new(),
    ];
    if let Some(call) = call.filter(|call| !js_trim(&call.content).is_empty()) {
        let label = t(keys::TOOL_ARGS, &[]);
        lines.extend(fenced_section(
            &label,
            &call.content,
            TOOL_ARGS_MAX_CHARS,
            t,
        ));
        lines.push(String::new());
    }
    match result {
        Some(result) => {
            let label = t(keys::TOOL_RESULT, &[]);
            lines.extend(fenced_section(
                &label,
                &result.content,
                TOOL_RESULT_MAX_CHARS,
                t,
            ));
            lines.push(String::new());
        }
        None => lines.extend([
            format!("*{}*", t(keys::TOOL_RESULT_MISSING, &[])),
            String::new(),
        ]),
    }
    lines.push("</details>".to_owned());
    lines.join("\n")
}

/// 工具审批：只写一行结论；待定 / 失效的不写。
pub(super) fn render_tool_permission(segment: &Seg, t: Translate<'_>) -> Option<String> {
    let name = escape_inline(
        segment
            .meta("toolName")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    );
    let key = match segment.meta("status").and_then(Value::as_str) {
        Some(PERMISSION_APPROVED) => keys::PERMISSION_APPROVED,
        Some(PERMISSION_DENIED) => keys::PERMISSION_DENIED,
        _ => return None,
    };
    Some(format!("> {}", t(key, &[("name", &name)])))
}
