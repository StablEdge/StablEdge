//! Agent 提问帧的小工具：选项文字、哪些题终端答不了、答不了时回什么。纯函数，好单测。

use serde_json::{json, Value};

/// 普通文字题的输入类型；没写 `input_kind` 也按它算。
const TEXT_INPUT_KIND: &str = "text";

/// 终端答不了的卡各自的拒绝标记（与 sidecar `_ACK_ONLY_MARKERS` 同值）：这些卡只认确认标记，
/// 发自由文本会被 sidecar 当没答（`success:false`），卡就挂到超时。
const DECLINE_MARKERS: &[(&str, &str)] = &[
    ("credential", "credential_declined"),
    ("secret_env", "secret_env_declined"),
    ("secret_env_delete", "secret_env_declined"),
    ("secret_env_token_grant", "secret_env_declined"),
    ("secret_env_remote_grant", "secret_env_declined"),
    ("plugin_activation", "plugin_declined"),
    ("share_confirm", "share_cancelled"),
    ("task_action_confirm", "task_action_cancelled"),
    ("task_dispatch_confirm", "task_dispatch_cancelled"),
];

fn str_field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 一道题的选项文字。
pub fn option_labels(question: &Value) -> Vec<String> {
    question
        .get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|o| match o.as_str() {
                    Some(text) => text.to_owned(),
                    None => str_field(o, "label").to_owned(),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 不是普通文字题的（凭据、密钥、各类确认卡，以及以后新加的种类）终端都还做不了。
pub fn needs_gui(question: &Value) -> bool {
    let kind = str_field(question, "input_kind");
    !kind.is_empty() && kind != TEXT_INPUT_KIND
}

/// 这类卡的拒绝标记；不认识的种类没有。
pub fn decline_marker(question: &Value) -> Option<&'static str> {
    let kind = str_field(question, "input_kind");
    DECLINE_MARKERS
        .iter()
        .find(|(k, _)| *k == kind)
        .map(|(_, marker)| *marker)
}

/// 终端答不了的卡代用户拒绝：发这类卡自己的拒绝标记，`free_text` 只放一句固定说明
/// （「终端处理不了，不是用户本人拒绝」），绝不带用户输入。不认识的种类只发说明。
pub fn gui_only_answer(question: &Value) -> Value {
    let selected: Vec<&str> = decline_marker(question).into_iter().collect();
    json!({
        "question_id": str_field(question, "id"),
        "selected": selected,
        "free_text": t!("tui:chat.question.guiOnlyAnswer"),
    })
}

/// 「当前前端处理不了」标记（宿主能力 `question.unsupported_marker`）：sidecar 告诉模型不是用户拒绝。
pub const UNSUPPORTED_MARKER: &str = "frontend_unsupported";

/// 这道题的 `input_kind`（没写为空）。
pub fn input_kind(question: &Value) -> &str {
    str_field(question, "input_kind")
}

/// 只回「处理不了」标记，不带 `free_text`。
pub fn unsupported_answer(question: &Value) -> Value {
    json!({ "question_id": str_field(question, "id"), "selected": [UNSUPPORTED_MARKER] })
}

/// 终端答不了的题回什么：宿主声明了 `question.unsupported_marker` 就回它，否则走拒绝表。
pub fn preset_for(question: &Value, unsupported: bool) -> Value {
    if unsupported {
        unsupported_answer(question)
    } else {
        gui_only_answer(question)
    }
}

/// 交给宿主收口的密钥题在 `turn.answer` 里的占位：只带拒绝标记、`free_text` 为空
/// （宿主把它换成登记表里的结果）。
pub fn registered_answer(question: &Value) -> Value {
    let selected: Vec<&str> = decline_marker(question).into_iter().collect();
    json!({ "question_id": str_field(question, "id"), "selected": selected, "free_text": "" })
}

/// sidecar 没收下带「处理不了」标记的作答（它不认识）：这些题改回拒绝表。返回改了没有。
pub fn downgrade(questions: &[Value], preset: &mut [Option<Value>]) -> bool {
    let mut changed = false;
    for (question, slot) in questions.iter().zip(preset.iter_mut()) {
        let unsupported = slot
            .as_ref()
            .and_then(|answer| answer.get("selected"))
            .and_then(Value::as_array)
            .is_some_and(|picked| picked.iter().any(|m| m == UNSUPPORTED_MARKER));
        if unsupported {
            *slot = Some(gui_only_answer(question));
            changed = true;
        }
    }
    changed
}

/// `turn.answer` 的应答里 sidecar 明说没收下（卡已超时、或答得不全）。老宿主不带这个字段就当收下。
pub fn answer_rejected(reply: &Value) -> bool {
    reply.get("success").and_then(Value::as_bool) == Some(false)
}

#[cfg(test)]
#[path = "prompts_tests.rs"]
mod tests;
