//! 投影输入里依赖别的 store 的几项（图形版各在一个前端模块里算）：模型 / 档位 / 模式
//! （bridgeModels.ts `conversationSetting`）、安全摘要（safetySummary.ts）、可续跑的 Complex 计划
//! （resumable.ts）、产物（bridgeArtifacts.ts）、卡片限时设置（stores/cardTimeoutStore.ts）。
use serde_json::{json, Value};

use super::super::view::{CardTimeouts, HarnessInput, SafetyInput, SettingInput};
use super::ack::{code, fail, Ack};
use crate::agent_output::{AgentOutputRow, AgentOutputService};
use crate::commands::sidecar::{
    sidecar_json_request_inner, SidecarJsonRequest, SidecarProxyHeader,
};
use crate::tui_bridge::host_api::Catalog;

/// 终端模式名（`tui_bridge::mode::names`）→ 手机模式名（models.ts `MOBILE_MODES`）。
pub(super) fn mobile_mode(tui: Option<&str>) -> &'static str {
    match tui {
        Some("chat") => "chat",
        Some("plan") => "plan",
        Some("agent_complex") => "complex",
        Some("task" | "task_builder") => "task",
        Some("focus") => "focus",
        _ => "agent",
    }
}

/// 手机模式名 → 终端 `turn.send` 的 `mode`；`task` / `focus` 原样交给终端，由它拒绝。
pub(super) fn tui_mode(mobile: &str) -> Option<&'static str> {
    match mobile {
        "agent" => Some("agent_lite"),
        "complex" => Some("agent_complex"),
        "chat" => Some("chat"),
        "plan" => Some("plan"),
        "task" => Some("task"),
        "focus" => Some("focus"),
        _ => None,
    }
}

fn str_at<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// 目录项的档位列表（`[{id, display_name, is_default}]`）。
pub(super) fn efforts_of(item: &Value) -> &[Value] {
    item.get("thinking_efforts")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

pub(super) fn catalog_item<'a>(catalog: &'a Catalog, key: &str) -> Option<&'a Value> {
    catalog
        .items
        .iter()
        .find(|item| str_at(item, "key") == Some(key))
}

/// models.ts `conversationModel`：对话记下的模型（没记过按目录第一个，同终端 `turn_model`）与档位
/// 显示文字；模型不在目录里两者都为空。
pub(super) fn setting_of(
    catalog: &Catalog,
    model: Option<String>,
    effort: Option<String>,
) -> SettingInput {
    let key = model.or_else(|| catalog.keys.first().cloned());
    let Some(item) = key.as_deref().and_then(|key| catalog_item(catalog, key)) else {
        return SettingInput::default();
    };
    let efforts = efforts_of(item);
    let wanted = effort.or_else(|| {
        efforts
            .iter()
            .find(|e| e.get("is_default") == Some(&Value::Bool(true)))
            .and_then(|e| str_at(e, "id"))
            .map(str::to_owned)
    });
    let label = wanted.and_then(|id| {
        efforts
            .iter()
            .find(|e| str_at(e, "id") == Some(id.as_str()))
            .and_then(|e| str_at(e, "display_name"))
            .map(str::to_owned)
    });
    SettingInput {
        model_key: key,
        effort: label,
        ..SettingInput::default()
    }
}

/// thread-safety/safetySummary.ts：到期时刻只在手机设的档上有。
pub(super) fn safety_of(thread_id: &str) -> SafetyInput {
    let state = crate::host::app_state();
    let view = crate::thread_safety::with_cache(state, |cache| cache.view(thread_id));
    let mobile = view.source == crate::thread_safety::Source::Mobile;
    SafetyInput {
        level: serde_json::to_value(view.level).unwrap_or(Value::Null),
        source: serde_json::to_value(view.source).unwrap_or(Value::Null),
        expires_at: if mobile {
            json!(view.expires_at)
        } else {
            Value::Null
        },
        revision: json!(view.revision),
    }
}

/// resumable.ts `harnessPlanOf`：被打断、可续跑、仍在进行中的计划，带当前步骤。
pub(super) fn harness_of(snapshot: &Value) -> Option<HarnessInput> {
    let flag = |key: &str| snapshot.get(key) == Some(&Value::Bool(true));
    let active = str_at(snapshot, "lifecycle") == Some("active");
    if !(flag("interrupted") && flag("resumable") && active) {
        return None;
    }
    let steps = snapshot.get("steps").and_then(Value::as_array);
    let current = str_at(snapshot, "current_step_id");
    let step = steps.and_then(|steps| match current {
        Some(id) => steps.iter().find(|step| str_at(step, "id") == Some(id)),
        None => snapshot
            .get("current_step_index")
            .and_then(Value::as_u64)
            .and_then(|index| steps.get(usize::try_from(index).ok()?)),
    });
    Some(HarnessInput {
        plan_id: str_at(snapshot, "harness_id")?.to_owned(),
        revision: snapshot
            .get("revision")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        todo: step
            .and_then(|step| str_at(step, "content"))
            .map(str::to_owned),
    })
}

// ── 产物 ──

/// 产物列表默认 / 最大条数（bridgeArtifacts.ts）。
const ARTIFACT_DEFAULT_LIMIT: u64 = 20;
const ARTIFACT_PAGE_LIMIT: u64 = 50;

/// 秒；个别来源给的是毫秒。
fn to_seconds(value: i64) -> i64 {
    if value > 1_000_000_000_000 {
        value / 1000
    } else {
        value
    }
}

pub(super) async fn artifact_rows(thread_id: &str) -> Result<Vec<AgentOutputRow>, String> {
    let state = crate::host::app_state();
    let guard = state.fs_guard.read().await;
    AgentOutputService::new(state.user_root(), state.conversations_dir())
        .list_thread(thread_id, &guard)
        .map_err(|error| error.to_string())
}

pub(super) fn artifacts_summary(rows: &[AgentOutputRow]) -> Option<Value> {
    let latest = rows.iter().map(|row| to_seconds(row.created_at)).max()?;
    Some(json!({ "count": rows.len(), "latest_at": latest.max(0) }))
}

/// `artifact.list {conversation_id, cursor?, limit?}`：新到旧分页；`cursor` 是上一页的 `next_cursor`。
pub(super) async fn artifact_list(thread_id: &str, body: &Value) -> Ack {
    let raw = body
        .get("limit")
        .and_then(Value::as_f64)
        .map_or(ARTIFACT_DEFAULT_LIMIT, |n| n.floor().max(1.0) as u64);
    let limit = raw.clamp(1, ARTIFACT_PAGE_LIMIT) as usize;
    let cursor = str_at(body, "cursor")
        .filter(|c| !c.is_empty())
        .unwrap_or("0");
    let Ok(offset) = cursor.parse::<usize>() else {
        return fail(code::BAD_REQUEST, "bad cursor");
    };
    let Ok(mut rows) = artifact_rows(thread_id).await else {
        return fail(code::INTERNAL, "could not read the artifact list");
    };
    rows.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
    let items: Vec<Value> = rows
        .iter()
        .skip(offset)
        .take(limit)
        .map(|row| {
            json!({
                "id": row.id, "conversation_id": row.thread_id, "name": row.file_name,
                "title": row.title, "mime": row.mime_type, "size": row.file_size,
                "source": row.source, "created_at": to_seconds(row.created_at),
            })
        })
        .collect();
    let mut reply = json!({ "items": items });
    if offset + limit < rows.len() {
        reply["next_cursor"] = Value::from((offset + limit).to_string());
    }
    Ok(reply)
}

// ── 卡片限时 ──

const GENERAL_SETTINGS: &str = "/api/v1/settings/general";
const UNTIMED_KEY: &str = "untimed_card_categories";
/// entities/chat/cardTimeouts.ts `CARD_TIMEOUT_CATEGORIES`（投影里同名常量不对外）。
pub(super) const CARD_TIMEOUT_CATEGORIES: &[&str] = &[
    "file_edit",
    "shell",
    "skill_script",
    "install",
    "memory",
    "rule_proposal",
    "browser",
    "ask_user",
    "other",
];

async fn general_settings(method: &str, body: Option<String>) -> Result<Vec<String>, String> {
    let headers = body.as_ref().map_or_else(Vec::new, |_| {
        vec![SidecarProxyHeader {
            name: "Content-Type".into(),
            value: "application/json".into(),
        }]
    });
    let request = SidecarJsonRequest {
        method: method.into(),
        path: GENERAL_SETTINGS.into(),
        body,
        headers,
    };
    let state = crate::host::app_state();
    let reply = sidecar_json_request_inner(state, request)
        .await
        .map_err(|error| error.code)?;
    if !(200..300).contains(&reply.status) {
        return Err(format!("status {}", reply.status));
    }
    let parsed: Value = serde_json::from_str(&reply.body).map_err(|e| e.to_string())?;
    let snapshot = parsed
        .get("data")
        .filter(|d| d.is_object())
        .unwrap_or(&parsed);
    let values = snapshot.get(UNTIMED_KEY).and_then(Value::as_array);
    Ok(values
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect())
}

pub(super) async fn load_untimed() -> Result<Vec<String>, String> {
    general_settings("GET", None).await
}

/// cardTimeouts.ts `normalizeUntimedCategories`：只认已知类别，去重。
fn normalize(values: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for value in values {
        let known = CARD_TIMEOUT_CATEGORIES.contains(&value.as_str());
        if known && !out.contains(&value) {
            out.push(value);
        }
    }
    out
}

/// cardTimeoutStore `syncFromSnapshot`：新确认为不限时的类别记下放开时刻。
pub(super) fn sync_untimed(settings: &mut CardTimeouts, values: Vec<String>) {
    let next = normalize(values);
    let now = chrono::Utc::now().timestamp_millis();
    for category in &next {
        if !settings.confirmed_untimed.contains(category) {
            settings
                .released_at
                .entry(category.clone())
                .or_default()
                .push(now);
        }
    }
    settings.untimed = next.clone();
    settings.confirmed_untimed = next;
    settings.loaded = true;
}

/// cardTimeoutStore `toggle`：整表替换，所以先读到当前值再写。
pub(super) async fn toggle_untimed(
    settings: &mut CardTimeouts,
    category: &str,
    untimed: bool,
) -> Result<(), String> {
    if !settings.loaded {
        let current = load_untimed().await?;
        sync_untimed(settings, current);
    }
    let mut next: Vec<String> = settings
        .untimed
        .iter()
        .filter(|item| item.as_str() != category)
        .cloned()
        .collect();
    if untimed {
        next.push(category.to_owned());
    }
    let body = json!({ UNTIMED_KEY: normalize(next) }).to_string();
    let saved = general_settings("PUT", Some(body)).await?;
    sync_untimed(settings, saved);
    Ok(())
}

#[cfg(test)]
#[path = "extras_tests.rs"]
mod tests;
