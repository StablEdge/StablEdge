//! 把库里残留的旧消息格式一次性迁成 segment 格式。
//!
//! 早期版本的对话以 `{id, role, content, timestamp, thinkingContent, toolCalls}` 落盘，
//! 导入 `user.db` 时原样搬入。前端分页按页各自转换会从 1 重新编号，与全量转换的
//! id / seqNo 互相冲突；宿主的 `total_count` 也按旧消息条数统计，和转换后的片段数对不上，
//! 完整水合因此永远失败。宿主侧迁移后两端只见 segment 格式。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

use super::thread_db::rewrite_messages_in_place;
use crate::storage::db::thread_content;

const RUNTIME_KEY_SEGMENTS_NORMALIZED: &str = "legacy_segments_normalized_v1";

pub(super) fn ensure_segments_normalized(conn: &Connection) -> rusqlite::Result<()> {
    let done: Option<String> = conn
        .query_row(
            "SELECT value FROM runtime_state WHERE key = ?1",
            [RUNTIME_KEY_SEGMENTS_NORMALIZED],
            |row| row.get(0),
        )
        .optional()?;
    if done.as_deref() == Some("1") {
        return Ok(());
    }
    // 升级链里 v49 先把旧格式转成逐段行，这里因此必须按两种存法的并集逐对话读取。
    for thread_id in thread_content::thread_ids_with_content(conn)? {
        let Some(raw) = thread_content::read(conn, &thread_id)? else {
            continue;
        };
        if let Some(segments) = normalize_thread_content(&thread_id, &raw) {
            let msg_count = segments
                .iter()
                .filter(|s| {
                    s.get("id")
                        .and_then(Value::as_str)
                        .is_some_and(|id| !id.is_empty())
                })
                .count() as i64;
            let encoded = serde_json::to_string(&segments).unwrap_or_else(|_| raw.clone());
            rewrite_messages_in_place(conn, &thread_id, &encoded, msg_count)?;
        }
    }
    conn.execute(
        "INSERT OR REPLACE INTO runtime_state (key, value) VALUES (?1, '1')",
        params![RUNTIME_KEY_SEGMENTS_NORMALIZED],
    )?;
    Ok(())
}

enum Item<'a> {
    Segment(&'a Map<String, Value>),
    Legacy(&'a Map<String, Value>),
}

fn classify(value: &Value) -> Option<Item<'_>> {
    let object = value.as_object()?;
    if object.get("segType").and_then(Value::as_str).is_some() {
        return Some(Item::Segment(object));
    }
    match object.get("role").and_then(Value::as_str) {
        Some("user" | "assistant") => Some(Item::Legacy(object)),
        _ => None,
    }
}

fn is_complete_segment(object: &Map<String, Value>) -> bool {
    object.get("threadId").is_some_and(Value::is_string)
        && object.get("turnId").is_some_and(Value::is_string)
        && object.get("seqNo").is_some_and(Value::is_number)
}

/// 需要迁移时返回新的 segment 数组；已是标准格式或含无法识别的条目时返回 `None`（原样保留）。
pub(super) fn normalize_thread_content(thread_id: &str, raw: &str) -> Option<Vec<Value>> {
    let parsed: Vec<Value> = serde_json::from_str(raw).ok()?;
    let items: Vec<Item<'_>> = parsed.iter().map(classify).collect::<Option<_>>()?;
    let needs_fix = items.iter().any(|item| match item {
        Item::Segment(object) => !is_complete_segment(object),
        Item::Legacy(_) => true,
    });
    if !needs_fix {
        return None;
    }

    let mut next_seq = items
        .iter()
        .filter_map(|item| match item {
            Item::Segment(object) => object.get("seqNo").and_then(Value::as_i64),
            Item::Legacy(_) => None,
        })
        .max()
        .unwrap_or(0)
        + 1;
    let mut out = Vec::with_capacity(items.len());
    let mut legacy = Vec::new();
    for (index, item) in items.into_iter().enumerate() {
        match item {
            Item::Segment(object) => {
                let mut segment = object.clone();
                if !segment.get("threadId").is_some_and(Value::is_string) {
                    segment.insert("threadId".into(), json!(thread_id));
                }
                if !segment.get("seqNo").is_some_and(Value::is_number) {
                    segment.insert("seqNo".into(), json!(next_seq));
                    next_seq += 1;
                }
                if !segment.get("turnId").is_some_and(Value::is_string) {
                    let key = id_text(segment.get("id")).unwrap_or_else(|| index.to_string());
                    segment.insert("turnId".into(), json!(format!("legacy-{key}")));
                }
                if id_text(segment.get("id")).is_none() {
                    let seq = segment.get("seqNo").cloned().unwrap_or(Value::Null);
                    segment.insert("id".into(), json!(format!("seg-{thread_id}-{seq}")));
                }
                out.push(Value::Object(segment));
            }
            Item::Legacy(object) => legacy.push(object),
        }
    }
    legacy.sort_by_key(|message| {
        message
            .get("timestamp")
            .and_then(Value::as_i64)
            .unwrap_or(0)
    });
    for message in legacy {
        push_legacy_message(thread_id, message, &mut next_seq, &mut out);
    }
    Some(out)
}

fn id_text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

fn text(message: &Map<String, Value>, key: &str) -> String {
    message
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// 与前端 `legacyMessagesToSegments` 同一套拆分规则与 id 约定。
fn push_legacy_message(
    thread_id: &str,
    message: &Map<String, Value>,
    next_seq: &mut i64,
    out: &mut Vec<Value>,
) {
    let message_id = id_text(message.get("id")).unwrap_or_else(|| next_seq.to_string());
    let turn_id = format!("legacy-{message_id}");
    let created_at = message
        .get("timestamp")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let mut push =
        |role: &str, seg_type: &str, content: String, extra: Option<(String, String)>| {
            let seq = *next_seq;
            *next_seq += 1;
            let mut segment = json!({
                "id": format!("seg-{thread_id}-{seq}"),
                "threadId": thread_id,
                "turnId": turn_id,
                "seqNo": seq,
                "createdAt": created_at,
                "role": role,
                "segType": seg_type,
                "content": content,
            });
            if let (Some((call_id, tool)), Some(object)) = (extra, segment.as_object_mut()) {
                object.insert("toolCallId".into(), json!(call_id));
                object.insert("toolName".into(), json!(tool));
            }
            out.push(segment);
        };

    if message.get("role").and_then(Value::as_str) == Some("user") {
        push("user", "user", text(message, "content"), None);
        return;
    }
    let thinking = text(message, "thinkingContent");
    if !thinking.is_empty() {
        push("assistant", "thinking", thinking, None);
    }
    if let Some(calls) = message.get("toolCalls").and_then(Value::as_array) {
        for (index, call) in calls.iter().enumerate() {
            let Some(call) = call.as_object() else {
                continue;
            };
            let call_id = format!("{message_id}:tool:{index}");
            let tool = text(call, "tool");
            push(
                "assistant",
                "tool_call",
                text(call, "input"),
                Some((call_id.clone(), tool.clone())),
            );
            let output = text(call, "output");
            if !output.is_empty() {
                push("assistant", "tool_result", output, Some((call_id, tool)));
            }
        }
    }
    let content = text(message, "content");
    if !content.is_empty() {
        push("assistant", "assistant_final", content, None);
    }
}

#[cfg(test)]
#[path = "thread_legacy_tests.rs"]
mod tests;
