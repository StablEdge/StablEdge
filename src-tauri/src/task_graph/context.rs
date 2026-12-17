//! 任务档请求里的 `task_builder_context`（前端 `builder/taskBuilderRequest.ts` 与
//! `taskBuilderResources.ts` 的 Rust 版）。
//!
//! 节点规格来自嵌入的导出文档；资源（可选模型、主动投递目标、agent 节点工具白名单）任一来源读
//! 不到就给空列表——缺了它模型仍可搭图，只是回到反问用户（同图形版）。

use std::time::Duration;

use serde_json::{json, Map, Value};

use super::applier::snapshot;
use super::draft::{blank_draft, display_name, DraftBook};
use super::schema;
use crate::channel::config::{ChannelConfig, ConnectorProvider};
use crate::commands::agent::models::enabled_model_catalog;
use crate::state::AppState;

/// agent 节点可选工具（无人值守白名单）的 sidecar 路由。
const AGENT_TOOLS_ROUTE: &str = "/api/v1/tools/unattended-allowlist";
const AGENT_TOOLS_TIMEOUT: Duration = Duration::from_secs(5);
const ENVELOPE_DATA: &str = "data";
const RAW_MODEL_KEY: &str = "model_key";
const RAW_DISPLAY_NAME: &str = "display_name";
const TOOL_NAME: &str = "name";
const TOOL_SUMMARY: &str = "summary";
/// 规格原文里不下发给模型的键（显示名换成渲染好的 `label`；执行语义只给宿主用）。
const SCHEMA_OMITTED: [&str; 2] = ["labelKey", "execution"];
const SCHEMA_CONFIG_FIELDS: &str = "configFields";
/// 配置字段里只给宿主换形用的键（图形版 `nodeSchemas()` 不带）。
const FIELD_OMITTED: &str = "nullable";

/// `nodeSchemas()`：规格原文去掉宿主专用键，补上按界面语言渲染的显示名。
fn node_schemas() -> Vec<Value> {
    schema::doc()
        .nodes
        .iter()
        .map(|node| {
            let mut item = node.raw.as_object().cloned().unwrap_or_default();
            for key in SCHEMA_OMITTED {
                item.remove(key);
            }
            if let Some(Value::Object(fields)) = item.get_mut(SCHEMA_CONFIG_FIELDS) {
                for field in fields.values_mut() {
                    if let Value::Object(field) = field {
                        field.remove(FIELD_OMITTED);
                    }
                }
            }
            item.insert(
                "label".into(),
                Value::from(schema::node_label(&node.node_type)),
            );
            Value::Object(item)
        })
        .collect()
}

/// 已授权的模型：清单里的 key，显示名取目录里的 `display_name`，没有就用 key。
async fn models(state: &AppState) -> Vec<Value> {
    let catalog = enabled_model_catalog(state).await;
    catalog
        .keys
        .iter()
        .map(|key| {
            let name = catalog
                .models
                .iter()
                .find(|item| item.get(RAW_MODEL_KEY).and_then(Value::as_str) == Some(key))
                .and_then(|item| item.get(RAW_DISPLAY_NAME).and_then(Value::as_str))
                .filter(|name| !name.trim().is_empty())
                .unwrap_or(key);
            json!({"model_key": key, "name": name})
        })
        .collect()
}

/// 不等对方先开口就能发的渠道（微信要带对方来信里的会话凭据，只能回复）。
fn sends_without_conversation(provider: ConnectorProvider) -> bool {
    provider != ConnectorProvider::Wechat
}

/// 主动投递目标（`loadIngressAccounts(PROACTIVE_SEND)`）：总开关开、账号启用、能主动发。
fn remote_targets(config: &ChannelConfig) -> Vec<Value> {
    if !config.enabled {
        return Vec::new();
    }
    config
        .accounts
        .iter()
        .filter(|account| account.enabled && sends_without_conversation(account.provider))
        .map(|account| {
            let peers: Vec<Value> = account
                .outbound_peer_allowlist
                .iter()
                .map(|peer| json!({"peer_id": peer.peer_id, "label": peer.label}))
                .collect();
            json!({
                "provider": account.provider,
                "account_id": account.account_id,
                "peers": peers,
            })
        })
        .collect()
}

/// `{data: [{name, summary}]}` → `[{name, summary}]`；形状不对的项丢掉。
fn tools_from_envelope(envelope: &Value) -> Vec<Value> {
    envelope
        .get(ENVELOPE_DATA)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let name = item.get(TOOL_NAME).and_then(Value::as_str)?;
                    let summary = item
                        .get(TOOL_SUMMARY)
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    Some(json!({"name": name, "summary": summary}))
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn agent_tools(state: &AppState) -> Vec<Value> {
    let Some(generation) = *state.sidecar_generation.read().await else {
        return Vec::new();
    };
    let client = crate::sidecar::SidecarHttp::new(Some(AGENT_TOOLS_TIMEOUT)).pinned(generation);
    let response = client.get(AGENT_TOOLS_ROUTE).send().await;
    let envelope = match response {
        Ok(response) => response.json::<Value>().await,
        Err(error) => Err(error),
    };
    match envelope {
        Ok(envelope) => tools_from_envelope(&envelope),
        Err(error) => {
            tracing::warn!(%error, "task builder context: agent tools unavailable");
            Vec::new()
        }
    }
}

/// 本会话各任务草稿的摘要（`task_id / name / saved`）。
fn draft_summaries(book: &DraftBook) -> Vec<Value> {
    book.drafts()
        .iter()
        .map(|draft| {
            json!({
                "task_id": draft.task_id,
                "name": display_name(draft),
                "saved": draft.saved_at.is_some(),
            })
        })
        .collect()
}

/// 对话页任务档的上下文：多任务开着，图是当前任务（还没有任务时是空白图）。
pub(crate) async fn build(state: &AppState, book: &DraftBook, default_model_key: &str) -> Value {
    let graph = match book.current() {
        Some(draft) => snapshot(draft),
        None => snapshot(&blank_draft("")),
    };
    let channel_config = state.user_config.read().await.channel_config.clone();
    let mut resources = Map::new();
    resources.insert("default_model_key".into(), Value::from(default_model_key));
    resources.insert("models".into(), Value::from(models(state).await));
    resources.insert(
        "remote_targets".into(),
        Value::from(remote_targets(&channel_config)),
    );
    resources.insert("agent_tools".into(), Value::from(agent_tools(state).await));
    json!({
        "task_id": book.current().map(|draft| draft.task_id.clone()),
        "node_schemas": node_schemas(),
        "graph": graph,
        "multi_task": true,
        "drafts": draft_summaries(book),
        "resources": resources,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_schemas_drop_host_only_keys_and_carry_a_label() {
        let schemas = node_schemas();
        assert_eq!(schemas.len(), schema::doc().nodes.len());
        for item in &schemas {
            assert!(item.get("labelKey").is_none());
            assert!(item.get("execution").is_none());
            assert!(item.get("label").and_then(Value::as_str).is_some());
            let fields = item.get(SCHEMA_CONFIG_FIELDS).and_then(Value::as_object);
            for field in fields.into_iter().flat_map(|fields| fields.values()) {
                assert!(field.get(FIELD_OMITTED).is_none());
            }
        }
    }

    #[test]
    fn tools_envelope_keeps_named_items_only() {
        let envelope =
            json!({"data": [{"name": "read_file", "summary": "读"}, {"summary": "无名"}]});
        assert_eq!(
            tools_from_envelope(&envelope),
            vec![json!({"name": "read_file", "summary": "读"})]
        );
        assert!(tools_from_envelope(&json!({"data": null})).is_empty());
    }

    #[test]
    fn reply_only_channels_are_not_targets() {
        assert!(!sends_without_conversation(ConnectorProvider::Wechat));
        assert!(sends_without_conversation(ConnectorProvider::Telegram));
        assert!(remote_targets(&ChannelConfig::default()).is_empty());
    }
}
