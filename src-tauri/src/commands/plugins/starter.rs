//! 新对话示例卡的两条命令（方案 uiux-1118/example-cards-v2 §4.1～§4.5）。
//!
//! - `plugin_starter_cards_list`：已启用插件的静态卡 + 动态卡缓存，i18n、授权降级、背景都由
//!   宿主处理好；只读缓存，不等 Worker。缓存该刷新时在后台调 `starter.list`。
//! - `plugin_starter_card_invoke`：任何一张卡被点击都调，宿主记一次插件使用；
//!   `send` 复核 `agent.trigger` 后交回正文，`invoke` 再调 Worker。前端只交插件和卡片 id，worker、method 由宿主从
//!   已验签清单（或宿主校验过的动态卡缓存）里取，前端无法伪造。

use std::time::Instant;

#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager, State};

use super::registry_error;
use super::starter_invoke_result::{invoke_error, invoke_result};
use super::topbar::topbar_worker_policy;
use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::manifest::{PluginStarterAction, PluginStarterProviderContribution};
use crate::plugin::registry::PluginRecord;
use crate::plugin::starter::package::display_data_url;
use crate::plugin::starter::provider::{
    cache_key, parse_starter_list, refresh_interval, StarterCache, STARTER_LIST_TIMEOUT,
};
use crate::plugin::starter::request::valid_locale;
use crate::plugin::starter::resolve::{
    find_card, resolve_plugin_cards, send_prompt, starter_send_allowed, DynamicStarterCards,
};
use crate::plugin::starter::usage::{load_last_used, order_by_recent_use, touch};
use crate::plugin::starter::view::{
    PluginStarterCard, PluginStarterInsert, PluginStarterInvokeResult,
};
use crate::plugin::starter::view_target::enabled_contributions;
use crate::plugin_worker::types::{WorkerCaller, WorkerCallerOrigin, WorkerInvokeRequest};
use crate::state::AppState;

const STARTER_CARD_NOT_FOUND: &str = "PLUGIN_STARTER_CARD_NOT_FOUND";
const STARTER_SEND_NOT_GRANTED: &str = "PLUGIN_STARTER_SEND_NOT_GRANTED";
/// 用户点击触发，插件可能要开界面，给得比 `starter.list` 宽。
const STARTER_INVOKE_TIMEOUT_MS: u64 = 10_000;

fn starter_error(code: &str, message: impl Into<String>) -> SerializableError {
    SerializableError::new(code, message.into())
}

fn require_locale(locale: &str) -> CommandResult<()> {
    if valid_locale(locale) {
        Ok(())
    } else {
        Err(starter_error(
            crate::plugin::codes::PLUGIN_INVALID_REQUEST,
            "locale is invalid",
        ))
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn host_request(
    state: &AppState,
    record: &PluginRecord,
    worker_id: &str,
    method: &str,
    params: serde_json::Value,
    timeout_ms: u64,
) -> WorkerInvokeRequest {
    WorkerInvokeRequest {
        client_request_id: None,
        caller: WorkerCaller {
            plugin_id: record.plugin_id.clone(),
            plugin_version: record.version.clone(),
            worker_id: worker_id.to_owned(),
            worker_instance_id: "starter".to_owned(),
            workspace_id: None,
            workspace_instance_id: None,
            snapshot_version: None,
            skill_name: None,
            thread_id: None,
            stream_id: None,
            user_id: Some(state.user_id()),
            // 宿主自己发起：作者可以把 `starter.*` 列进 `host_only_methods`，界面就调不到。
            origin: WorkerCallerOrigin::Host,
        },
        service_id: None,
        method: method.to_owned(),
        params_json: params.to_string(),
        policy: topbar_worker_policy(&record.manifest.workers, worker_id),
        timeout_ms: Some(timeout_ms),
    }
}

/// 只传 `locale`，不传对话内容（方案 R6）。失败、超时、返回不合规都得到 `None`。
async fn fetch_starter_list(
    state: &AppState,
    record: &PluginRecord,
    provider: &PluginStarterProviderContribution,
    locale: &str,
) -> Option<DynamicStarterCards> {
    let request = host_request(
        state,
        record,
        &provider.worker,
        &provider.method,
        serde_json::json!({ "locale": locale }),
        STARTER_LIST_TIMEOUT.as_millis() as u64,
    );
    match state.worker_broker.invoke(request).await {
        Ok(result) => {
            let parsed = parse_starter_list(&result.result_json, &record.manifest);
            if parsed.is_none() {
                tracing::warn!(plugin_id = %record.plugin_id, "starter.list response is invalid");
            }
            parsed
        }
        Err(error) => {
            tracing::warn!(plugin_id = %record.plugin_id, %error, "starter.list failed");
            None
        }
    }
}

/// 到了刷新间隔就在后台拉一次；本次列表照旧用旧缓存。
#[cfg(feature = "gui")]
fn schedule_refresh(
    app: &AppHandle,
    record: &PluginRecord,
    provider: &PluginStarterProviderContribution,
    key: &str,
    locale: &str,
) {
    let due = StarterCache::global().begin_refresh(
        key,
        &record.version,
        locale,
        refresh_interval(provider),
        Instant::now(),
    );
    if !due {
        return;
    }
    let (app, record, provider) = (app.clone(), record.clone(), provider.clone());
    let (key, locale) = (key.to_owned(), locale.to_owned());
    crate::runtime::spawn_background(async move {
        let state = app.state::<AppState>();
        let result = fetch_starter_list(&state, &record, &provider, &locale).await;
        StarterCache::global().finish_refresh(&key, &record.version, &locale, result);
    });
}

/// 已启用插件的示例卡，平铺返回。插件之间按最近使用排好（`usage`），同一插件内
/// 按「动态在前、priority 大的在前」、最多 3 张。轮流取卡、数量上限、设置里的开关和隐藏的卡
/// 由前端处理。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_starter_cards_list(
    app: AppHandle,
    state: State<'_, AppState>,
    locale: String,
) -> CommandResult<Vec<PluginStarterCard>> {
    require_locale(&locale)?;
    let mut records = state
        .plugin_manager
        .registry()
        .list()
        .map_err(registry_error)?;
    records.retain(|record| enabled_contributions(record).is_some());
    if records.is_empty() {
        return Ok(Vec::new());
    }
    let plugin_root = state.plugin_dir();
    let last_used = load_last_used(&state.user_root(), &plugin_root);
    order_by_recent_use(&mut records, &last_used, |record| {
        (record.plugin_id.as_str(), record.installed_at)
    });
    let user = state.user_id();
    let now = now_ms();
    let mut cards = Vec::new();
    for record in &records {
        let Some(contributions) = enabled_contributions(record) else {
            continue;
        };
        let key = cache_key(&user, &record.plugin_id);
        let dynamic = match contributions.starter_provider.as_ref() {
            Some(provider) => {
                schedule_refresh(&app, record, provider, &key, &locale);
                StarterCache::global().snapshot(&key, &record.version, &locale, now)
            }
            None => DynamicStarterCards::default(),
        };
        cards.extend(resolve_plugin_cards(record, &locale, &dynamic, |path| {
            display_data_url(record, &plugin_root, path)
        }));
    }
    Ok(cards)
}

/// 点击任一张卡都调：先记一次插件使用。fill 到此为止；send 由宿主复核 `agent.trigger`（口径见
/// `starter_send_allowed`），
/// 通过后交回正文，前端当作用户消息发出（用户 11-18 定，不要求插件界面开着）；invoke 再调
/// 清单声明的 Worker 的 `starter.*` 方法，参数为 `{ card_id, locale }`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_starter_card_invoke(
    state: State<'_, AppState>,
    plugin_id: String,
    card_id: String,
    locale: String,
) -> CommandResult<PluginStarterInvokeResult> {
    require_locale(&locale)?;
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .map_err(registry_error)?
        .ok_or_else(|| starter_error(STARTER_CARD_NOT_FOUND, "plugin is not installed"))?;
    let contributions = enabled_contributions(&record)
        .ok_or_else(|| starter_error(STARTER_CARD_NOT_FOUND, "plugin is not enabled"))?;
    let key = cache_key(&state.user_id(), &record.plugin_id);
    let dynamic = contributions
        .starter_provider
        .as_ref()
        .map(|_| StarterCache::global().snapshot(&key, &record.version, &locale, now_ms()))
        .unwrap_or_default();
    let card = find_card(contributions, &dynamic, &card_id)
        .ok_or_else(|| starter_error(STARTER_CARD_NOT_FOUND, "starter card is not found"))?;
    touch(&state.plugin_dir(), &record.plugin_id, now_ms());
    match card.action_or_default() {
        PluginStarterAction::Invoke => {}
        PluginStarterAction::Fill => return Ok(PluginStarterInvokeResult::default()),
        // 兼容：前端点 insert 卡直接调 `plugin_chat_chip_resolve`（使用在那里记），不调 Worker。
        PluginStarterAction::Insert => {
            return Ok(PluginStarterInvokeResult {
                insert: card.chip.map(|chip| PluginStarterInsert {
                    chip,
                    ..Default::default()
                }),
                ..Default::default()
            })
        }
        PluginStarterAction::Send if !starter_send_allowed(&record) => {
            return Err(starter_error(
                STARTER_SEND_NOT_GRANTED,
                "agent.trigger is not granted",
            ))
        }
        PluginStarterAction::Send => {
            let prompt = send_prompt(&record, &locale, &dynamic, &card_id).ok_or_else(|| {
                starter_error(STARTER_CARD_NOT_FOUND, "starter card is not shown")
            })?;
            return Ok(PluginStarterInvokeResult {
                send_prompt: Some(prompt),
                ..Default::default()
            });
        }
    }
    let (Some(worker_id), Some(method)) = (card.worker.as_deref(), card.method.as_deref()) else {
        return Err(starter_error(
            STARTER_CARD_NOT_FOUND,
            "starter card has no worker method",
        ));
    };
    let request = host_request(
        &state,
        &record,
        worker_id,
        method,
        serde_json::json!({ "card_id": card.id, "locale": locale }),
        STARTER_INVOKE_TIMEOUT_MS,
    );
    let result = state
        .worker_broker
        .invoke(request)
        .await
        .map_err(invoke_error)?;
    invoke_result(&record, contributions, &result.result_json)
}
