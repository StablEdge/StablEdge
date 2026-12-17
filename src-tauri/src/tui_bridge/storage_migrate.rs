//! `storage.locations.migrate.preview` / `storage.locations.migrate`：知识库与插件数据目录迁移（定稿 12、13）。
//!
//! 迁移本身调 `admin_core::migrate`（图形版 `storage_migrate` 调的同一份）：目标必须为空或不存在、有对话在跑时拒绝、
//! 插件数据迁移先停插件后照单重启、写配置之前失败整体撤回。这里只多做终端独有的：
//!
//! - **预览绑定**：预览时记下种类、路径和预览结果，回 `preview_id`；执行时只认 `preview_id`，预览过期、找不到或
//!   数据位置在这之间变了（另一端刚迁过）回 `TUI_BRIDGE_MANAGE_STALE`，免得用户确认的是一条路径、搬的是另一条；
//! - **宿主侧确认**：执行必须带 `confirm: true`；插件数据迁移会删掉旧目录（回不来），另要照抄旧目录名
//!   （`confirm_text`）。知识库旧目录只改名留作备份，确认一次即可。

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::names::params;
use super::{check_confirm_text, confirm_card, confirmed, host_ctx, service_error, text_keys};
use crate::commands::storage::admin_core::migrate::{self as core, MigratePlan};
use crate::commands::storage::admin_core::{self, MigrateKind};
use crate::settings_core::SettingsInitiator;
use crate::tui_bridge::manage::{bad_param, to_json, write_guard};
use crate::tui_bridge::protocol::connect::codes::MANAGE_STALE;
use crate::tui_bridge::protocol::{required_str, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;

/// 预览多久内可以拿来执行（够用户读完确认卡）。
pub(super) const PREVIEW_TTL: Duration = Duration::from_secs(10 * 60);
/// 同时记着的预览上限；超了先丢最早的。
pub(super) const MAX_PREVIEWS: usize = 16;
/// 账号写保护用的操作名。
const OP_MIGRATE: &str = "tui_storage_migrate";
/// 确认卡里放预览结果的字段名。
const FIELD_PLAN: &str = "plan";

/// 一次预览记下的东西：执行时按它核对。
#[derive(Debug, Clone)]
pub(super) struct Preview {
    pub kind: MigrateKind,
    pub plan: MigratePlan,
    pub at: Instant,
}

static PREVIEWS: LazyLock<Mutex<HashMap<String, Preview>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn previews() -> std::sync::MutexGuard<'static, HashMap<String, Preview>> {
    PREVIEWS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn stale() -> BridgeError {
    localized(MANAGE_STALE, text_keys::STALE, &[])
}

/// 记一次预览，回 `preview_id`。
fn remember(kind: MigrateKind, plan: MigratePlan) -> String {
    remember_at(kind, plan, Instant::now())
}

/// 按给定时刻记一次预览（单测用来造过期的预览）。顺手清掉过期的，超上限丢最早的。
pub(super) fn remember_at(kind: MigrateKind, plan: MigratePlan, at: Instant) -> String {
    let mut table = previews();
    table.retain(|_, preview| preview.at.elapsed() < PREVIEW_TTL);
    while table.len() >= MAX_PREVIEWS {
        let Some(oldest) = table
            .iter()
            .min_by_key(|(_, preview)| preview.at)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        table.remove(&oldest);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let preview = Preview { kind, plan, at };
    table.insert(id.clone(), preview);
    id
}

/// 取一份没过期的预览；找不到或过期回 STALE。
pub(super) fn recall(preview_id: &str) -> Result<Preview, BridgeError> {
    previews()
        .get(preview_id)
        .filter(|preview| preview.at.elapsed() < PREVIEW_TTL)
        .cloned()
        .ok_or_else(stale)
}

fn forget(preview_id: &str) {
    previews().remove(preview_id);
}

/// 插件数据迁移要照抄的文字：旧目录的最后一段（取不到用整条路径）；知识库迁移不要。
pub(super) fn confirm_text_for(kind: MigrateKind, from: &str) -> Option<String> {
    if kind != MigrateKind::PluginData {
        return None;
    }
    let name = Path::new(from)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty());
    Some(name.unwrap_or_else(|| from.to_owned()))
}

/// 新目录：本机绝对路径，原样使用（不像图形版选目录那样自动补子目录名）。
fn target_path(params: &Value) -> Result<&str, BridgeError> {
    let raw = required_str(params, params::PATH)?;
    if !Path::new(raw).is_absolute() {
        return Err(bad_param(params::PATH));
    }
    Ok(raw)
}

pub(super) async fn preview(params: &Value) -> BridgeResult {
    let kind = MigrateKind::parse(required_str(params, params::KIND)?).map_err(service_error)?;
    let path = target_path(params)?;
    let state = crate::host::app_state();
    let plan = core::plan(state, kind, path).await.map_err(service_error)?;
    let confirm_text = confirm_text_for(kind, &plan.from);
    let plan_view = to_json(&plan);
    let preview_id = remember(kind, plan);
    Ok(json!({
        "preview_id": preview_id,
        "plan": plan_view,
        "confirm_text": confirm_text,
    }))
}

/// 预览之后数据位置有没有变（另一端刚迁过）：当前目录与预览时的 `from` 不同就算变了。
async fn location_moved(kind: MigrateKind, from: &str) -> bool {
    let locations = admin_core::locations(crate::host::app_state()).await;
    let current = match kind {
        MigrateKind::KnowledgeBase => locations.knowledge_base_path,
        MigrateKind::PluginData => locations.plugin_data_path,
    };
    current != from
}

fn confirm_prompt(kind: MigrateKind) -> &'static str {
    match kind {
        MigrateKind::KnowledgeBase => text_keys::MIGRATE_KB_CONFIRM,
        MigrateKind::PluginData => text_keys::MIGRATE_PLUGIN_DATA_CONFIRM,
    }
}

pub(super) async fn apply(params: &Value) -> BridgeResult {
    let preview_id = required_str(params, params::PREVIEW_ID)?;
    let preview = recall(preview_id)?;
    let plan = &preview.plan;
    if location_moved(preview.kind, &plan.from).await {
        forget(preview_id);
        return Err(stale());
    }
    let confirm_text = confirm_text_for(preview.kind, &plan.from);
    if !confirmed(params) {
        let count = plan.plugins_to_restart.len().to_string();
        let prompt_params = [
            ("from", plan.from.as_str()),
            ("to", plan.to.as_str()),
            ("count", count.as_str()),
        ];
        return Err(confirm_card(
            confirm_prompt(preview.kind),
            &prompt_params,
            FIELD_PLAN,
            to_json(plan),
            confirm_text.as_deref(),
        ));
    }
    if let Some(expected) = confirm_text.as_deref() {
        check_confirm_text(params, expected)?;
    }
    let state = crate::host::app_state();
    let ctx = host_ctx()?;
    let _scope = write_guard(state, OP_MIGRATE).await?;
    let result = core::apply(ctx, preview.kind, &plan.to, SettingsInitiator::Terminal)
        .await
        .map_err(service_error)?;
    forget(preview_id);
    Ok(to_json(&result))
}
