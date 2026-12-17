//! 对话 / 项目管理与目录类请求：改名、置顶、删除（bridgeProjects.ts、bridgeManage.ts），模型目录
//! （bridgeModels.ts `handleModels`），卡片限时（bridgeTimeout.ts `handleCardTimeoutSet`），产物列表
//! （bridgeArtifacts.ts）。改对话 / 项目都走与侧栏同锁同写法的宿主入口（`thread_manage`、
//! `workspace_ops`）。
use std::path::Path;

use serde_json::{json, Value};

use super::super::view::ProjectInput;
use super::ack::{self, code, fail, ok, Ack};
use super::folders::{self, ThreadFolders};
use super::{extras, inputs, Core};
use crate::commands::storage::thread_manage;
use crate::storage::workspace_ops;
use crate::tui_bridge::host_api;

fn str_at<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/// models.ts `contentEtag`：JSON 文本按 UTF-16 码元做 FNV-1a 32。
pub(super) fn content_etag(value: &Value) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for unit in value.to_string().encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{hash:08x}")
}

// ── 项目 ──

/// 全部项目（含已归档，投影自己滤）与对话的分组归属；分组从 user.db 读（[`folders`]），
/// 读不到时按没有分组（项目列表照推）。
pub(super) async fn load_projects() -> Result<(Vec<ProjectInput>, ThreadFolders), String> {
    let root = crate::host::app_state().user_root();
    let rows = crate::runtime::spawn_blocking(move || workspace_ops::list_workspaces(&root))
        .await
        .map_err(|error| error.to_string())??;
    let mut index = folders::load().await.unwrap_or_else(|error| {
        tracing::warn!(%error, "mobile folder list failed");
        folders::FolderIndex::default()
    });
    let projects = rows.into_iter().map(|row| ProjectInput {
        folders: index.by_project.remove(&row.uuid).unwrap_or_default(),
        id: row.uuid,
        name: row.name,
        pinned: row.is_pinned,
        kind: Some(row.kind),
        archived: row.archived_at.is_some(),
    });
    Ok((projects.collect(), index.by_thread))
}

async fn write_project<F>(core: &mut Core, write: F) -> Ack
where
    F: FnOnce(&Path) -> Result<(), String> + Send + 'static,
{
    let root = crate::host::app_state().user_root();
    let written = crate::runtime::spawn_blocking(move || write(&root))
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result);
    core.caches.invalidate_projects();
    core.dirty = true;
    super::kick();
    match written {
        Ok(()) => ok(),
        Err(error) => {
            tracing::warn!(%error, "mobile project update failed");
            fail(code::REJECTED, "desktop could not save the project")
        }
    }
}

/// `project.pin {project_id, pinned}` / `project.rename {project_id, name}`。
pub(super) async fn project(kind: &str, body: &Value) -> Ack {
    let project_id = ack::str_of(body, "project_id").to_owned();
    let mut core = super::core().await;
    core.caches.invalidate_projects();
    if !core
        .caches
        .projects()
        .await
        .iter()
        .any(|p| p.id == project_id)
    {
        return fail(code::NOT_FOUND, "");
    }
    match kind {
        "project.pin" => {
            let Some(pinned) = body.get("pinned").and_then(Value::as_bool) else {
                return fail(code::BAD_REQUEST, "");
            };
            write_project(&mut core, move |root| {
                workspace_ops::set_workspace_pinned(root, &project_id, pinned)
            })
            .await
        }
        "project.rename" => {
            let name = ack::str_of(body, "name").trim().to_owned();
            if name.is_empty() {
                return fail(code::BAD_REQUEST, "name is empty");
            }
            write_project(&mut core, move |root| {
                workspace_ops::rename_workspace(root, &project_id, &name)
            })
            .await
        }
        _ => fail(code::BAD_REQUEST, "unsupported"),
    }
}

// ── 对话 ──

/// `conversation.rename {title}` / `conversation.pin {pinned}` / `conversation.delete`。
pub(super) async fn conversation(kind: &str, body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let mut core = super::core().await;
    if inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    let state = crate::host::app_state();
    let done = match kind {
        "conversation.rename" => {
            let title = ack::str_of(body, "title").trim();
            if title.is_empty() {
                return fail(code::BAD_REQUEST, "title is empty");
            }
            thread_manage::rename(state, thread_id, title).await
        }
        "conversation.pin" => {
            let Some(pinned) = body.get("pinned").and_then(Value::as_bool) else {
                return fail(code::BAD_REQUEST, "");
            };
            thread_manage::set_pinned(state, thread_id, pinned).await
        }
        // 手机上用户删对话：连带子代理对话（Q-286-6）。
        "conversation.delete" => thread_manage::delete(state, thread_id, true).await,
        _ => return fail(code::BAD_REQUEST, "unsupported"),
    };
    core.caches.invalidate(Some(thread_id));
    core.dirty = true;
    super::kick();
    if let Err(error) = done {
        tracing::warn!(code = %error.code, kind, "mobile conversation update failed");
        return fail(code::INTERNAL, "desktop could not save the conversation");
    }
    if kind == "conversation.delete" {
        core.plugins.remove(thread_id);
    }
    if kind != "conversation.rename" {
        host_api::notify_thread(thread_id, inputs::busy(thread_id).await);
    }
    ok()
}

// ── 模型 ──

/// models.ts `modelCatalog` 的一项：显示名、档位显示文字、默认档位（宿主按目录标的默认档）。
fn model_item(item: &Value) -> Value {
    let key = str_at(item, "key");
    let name = Some(str_at(item, "display_name"))
        .filter(|name| !name.is_empty())
        .unwrap_or(key);
    let mut out = json!({ "key": key, "name": name });
    let efforts = extras::efforts_of(item);
    let labels: Vec<&str> = efforts
        .iter()
        .filter_map(|effort| effort.get("display_name").and_then(Value::as_str))
        .collect();
    if !labels.is_empty() {
        out["efforts"] = json!(labels);
        let default = efforts
            .iter()
            .find(|effort| effort.get("is_default") == Some(&Value::Bool(true)))
            .and_then(|effort| effort.get("display_name"))
            .and_then(Value::as_str);
        if let Some(label) = default {
            out["default_effort"] = Value::from(label);
        }
    }
    out
}

/// `models.list {etag?}`。终端没有「新对话默认模型」，`default_key` 用终端新对话会用的目录第一个。
pub(super) async fn models(body: &Value) -> Ack {
    let catalog = super::core().await.caches.catalog().await;
    if catalog.items.is_empty() {
        let fail = ack::Fail::new(
            code::DESKTOP_UNAVAILABLE,
            "model catalog is not loaded on the desktop",
        );
        return Err(fail.internal(ack::internal::PROVIDER_UNAVAILABLE));
    }
    let items: Vec<Value> = catalog.items.iter().map(model_item).collect();
    let mut shaped = json!({ "items": items });
    if let Some(key) = catalog.keys.first() {
        shaped["default_key"] = Value::from(key.as_str());
    }
    let etag = content_etag(&shaped);
    if ack::str_of(body, "etag") == etag {
        return Ok(json!({ "not_modified": true, "etag": etag }));
    }
    shaped["etag"] = Value::from(etag);
    Ok(shaped)
}

// ── 卡片限时与产物 ──

/// `card_timeout.set {category, untimed}`：与点卡片底部「此类不限时」开关相同。
pub(super) async fn card_timeout(body: &Value) -> Ack {
    let category = body
        .get("category")
        .and_then(Value::as_str)
        .filter(|category| extras::CARD_TIMEOUT_CATEGORIES.contains(category));
    let untimed = body.get("untimed").and_then(Value::as_bool);
    let (Some(category), Some(untimed)) = (category, untimed) else {
        return fail(code::BAD_REQUEST, "unknown category");
    };
    let mut core = super::core().await;
    let saved = extras::toggle_untimed(&mut core.caches.card_timeouts, category, untimed).await;
    core.dirty = true;
    super::kick();
    if let Err(error) = saved {
        tracing::warn!(%error, "mobile card timeout setting was not saved");
        return fail(code::INTERNAL, "could not save the setting");
    }
    ok()
}

/// `artifact.list {conversation_id, cursor?, limit?}`。
pub(super) async fn artifacts(body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let mut core = super::core().await;
    if inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    drop(core);
    extras::artifact_list(thread_id, body).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn etag_matches_the_phone_side_fnv1a() {
        // models.ts contentEtag(JSON.stringify({}))，即对 "{}" 两个码元做 FNV-1a 32。
        assert_eq!(content_etag(&json!({})), "5465b825");
        assert_eq!(content_etag(&json!({})).len(), 8);
        assert_ne!(
            content_etag(&json!({ "a": 1 })),
            content_etag(&json!({ "a": 2 }))
        );
    }

    #[test]
    fn model_items_carry_effort_labels_and_the_default_one() {
        let item = json!({ "key": "m1", "display_name": "", "thinking_efforts": [
            { "id": "low", "display_name": "Low", "is_default": false },
            { "id": "high", "display_name": "High", "is_default": true },
        ] });
        let shaped = model_item(&item);
        assert_eq!(shaped["name"], "m1");
        assert_eq!(shaped["efforts"], json!(["Low", "High"]));
        assert_eq!(shaped["default_effort"], "High");
        let bare = model_item(&json!({ "key": "m2", "display_name": "Two" }));
        assert_eq!(bare, json!({ "key": "m2", "name": "Two" }));
    }
}
