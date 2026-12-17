//! sidecar 通用设置（`/api/v1/settings/general`）的读与部分更新（方案 C N7 提示词缓存、N8w 等待时间与
//! 卡片时限、N10 运行方式、N11 影子仓库排除）。真源与落盘都在 sidecar（失败时它整笔回滚），宿主只转一手：
//!
//! - [`read`]：GET 一次，回 `data`（新 sidecar 另带 `limits` 与 `card_timeout_categories`）；
//! - [`patch`]：校验 → 可选的 `base` 并发检查 → 只 PUT 有变化的字段 → 按 section 发写后通知。
//!
//! 执行确认开关 `agent_safety_confirmation_enabled` 是宿主独占的（必须走
//! `thread_safety::global::set_global`，它要维护 revision 与 `thread_safety_changed`），这里一律拒绝。
//! 数值上下限以 sidecar 为准：GET 带了 `limits` 就先在宿主这边查一遍（越界能报出 min/max），
//! 没带（老 sidecar）就交给 sidecar 的 422。

use std::time::Duration;

use serde_json::{Map, Value};

use super::{notify, SettingsInitiator, LOG_TARGET};
use crate::host::context::HostContext;
use crate::state::AppState;
use crate::tui_bridge::protocol_settings_write::sections;

#[path = "general_rules.rs"]
mod rules;
use rules::{changed_fields, check_base, check_limits, group_by_section};

/// sidecar 路由（与 `thread_safety::global` 同一个）。
const ROUTE: &str = "/api/v1/settings/general";
/// PUT / GET 超时：和全局安全档写入同一档。
const TIMEOUT: Duration = crate::thread_safety::THREAD_SAFETY_GLOBAL_PUT_TIMEOUT;

/// sidecar 通用设置的字段名（= `settings_routes.py` 的 `GeneralSnapshot`）。
pub(crate) mod fields {
    pub(crate) const MAX_ITERATIONS: &str = "max_iterations";
    pub(crate) const HARNESS_ENABLED: &str = "harness_enabled";
    pub(crate) const LITE_GRANULAR_TODOS_ENABLED: &str = "lite_granular_todos_enabled";
    pub(crate) const SUBAGENT_MAX_CONCURRENCY: &str = "subagent_max_concurrency";
    pub(crate) const APPROVAL_TIMEOUT_SECONDS: &str = "approval_timeout_seconds";
    pub(crate) const UNTIMED_CARD_CATEGORIES: &str = "untimed_card_categories";
    pub(crate) const PROMPT_CACHE_TTL: &str = "prompt_cache_ttl";
    pub(crate) const SUBAGENT_SHADOW_EXCLUDES: &str = "subagent_shadow_excludes";
    /// 宿主独占：只能经 `set_global` 改。
    pub(crate) const CONFIRMATION_ENABLED: &str = "agent_safety_confirmation_enabled";
    /// GET 附带的只读部分：数值上下限 `{字段: {min, max}}`、卡片类别全集。
    pub(crate) const LIMITS: &str = "limits";
    pub(crate) const CARD_TIMEOUT_CATEGORIES: &str = "card_timeout_categories";
    pub(crate) const LIMIT_MIN: &str = "min";
    pub(crate) const LIMIT_MAX: &str = "max";
}

/// 能经 [`patch`] 写的字段，以及改了以后报哪个 section。
pub(crate) const WRITABLE: [(&str, &str); 8] = [
    (fields::MAX_ITERATIONS, sections::RUNTIME),
    (fields::HARNESS_ENABLED, sections::RUNTIME),
    (fields::LITE_GRANULAR_TODOS_ENABLED, sections::RUNTIME),
    (fields::SUBAGENT_MAX_CONCURRENCY, sections::RUNTIME),
    (fields::APPROVAL_TIMEOUT_SECONDS, sections::SAFETY),
    (fields::UNTIMED_CARD_CATEGORIES, sections::SAFETY),
    (fields::PROMPT_CACHE_TTL, sections::MODELS),
    (fields::SUBAGENT_SHADOW_EXCLUDES, sections::SUBAGENT_WS),
];

/// sidecar 失败信封里 `error` 的前缀：落盘失败（这两种 sidecar 已整笔回滚）。
const PERSIST_FAILED_PREFIXES: [&str; 2] = ["SCOPE_NOT_PUSHED", "PERSIST_FAILED"];
/// FastAPI 校验失败的状态码与信封字段。
const STATUS_UNPROCESSABLE: u16 = 422;
const ENVELOPE_SUCCESS: &str = "success";
const ENVELOPE_ERROR: &str = "error";

/// [`read`] / [`patch`] 的错误。结构化，不带文案：桥映射成 §90 的码，以后的图形版入口映射回原 wire。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum GeneralError {
    /// sidecar 没就绪、连不上或回了看不懂的东西。
    Unavailable(String),
    /// 想写宿主独占的字段。
    HostOnly { field: &'static str },
    /// 数值越界（闭区间，取自 sidecar 的 `limits`）。
    OutOfRange {
        field: &'static str,
        min: u64,
        max: u64,
    },
    /// 字段不认识、类型不对，或 sidecar 的 422：`detail` 是原因（不含设置值以外的内容）。
    Invalid { field: String, detail: String },
    /// 带了 `base`，当前值和它不同：什么都没写，`current` 是 sidecar 当前的整份 `data`。
    Stale { current: Value },
    /// sidecar 落盘失败（已整笔回滚）。
    Storage(String),
}

/// 字段归哪个 section；不在 [`WRITABLE`] 里为 `None`。
pub(crate) fn section_of(field: &str) -> Option<(&'static str, &'static str)> {
    WRITABLE.iter().copied().find(|(name, _)| *name == field)
}

fn state_of(ctx: &HostContext) -> Result<&AppState, GeneralError> {
    ctx.try_state()
        .ok_or_else(|| GeneralError::Unavailable("app state is not ready".to_owned()))
}

/// 只读：sidecar 当前的通用设置 `data`。
pub(crate) async fn read(ctx: &HostContext) -> Result<Value, GeneralError> {
    let state = state_of(ctx)?;
    crate::thread_safety::global::read_general(state)
        .await
        .map_err(GeneralError::Unavailable)
}

/// 部分更新通用设置。`changes` 只放要改的字段；`base` 是调用方上次读到的值（只比对它带的字段）。
///
/// 顺序：拒绝宿主独占与不认识的字段 → GET 当前值 → `base` 检查 → 按 `limits` 查范围 → 只 PUT 值真变了的
/// 字段（都没变就不 PUT、不通知）→ 每个有变化的 section 发一次 [`notify::changed`]。回写入后的 `data`。
pub(crate) async fn patch(
    ctx: &HostContext,
    changes: Map<String, Value>,
    base: Option<&Map<String, Value>>,
    initiator: SettingsInitiator,
) -> Result<Value, GeneralError> {
    for field in changes.keys() {
        if field == fields::CONFIRMATION_ENABLED {
            return Err(GeneralError::HostOnly {
                field: fields::CONFIRMATION_ENABLED,
            });
        }
        if section_of(field).is_none() {
            return Err(GeneralError::Invalid {
                field: field.clone(),
                detail: rules::UNKNOWN_FIELD.to_owned(),
            });
        }
    }
    let state = state_of(ctx)?;
    let current = crate::thread_safety::global::read_general(state)
        .await
        .map_err(GeneralError::Unavailable)?;
    if let Some(base) = base {
        check_base(&current, base)?;
    }
    check_limits(&current, &changes)?;
    let changed = changed_fields(&current, &changes);
    if changed.is_empty() {
        return Ok(current);
    }
    let body: Map<String, Value> = changed
        .iter()
        .filter_map(|field| {
            changes
                .get(*field)
                .map(|v| ((*field).to_owned(), v.clone()))
        })
        .collect();
    let written = put(state, Value::Object(body)).await?;
    for (section, names) in group_by_section(&changed) {
        notify::changed(ctx, section, &names, initiator);
    }
    Ok(written)
}

/// PUT 一次，回成功信封里的 `data`。
async fn put(state: &AppState, body: Value) -> Result<Value, GeneralError> {
    let generation = state
        .sidecar_generation
        .read()
        .await
        .ok_or_else(|| GeneralError::Unavailable("sidecar is not ready".to_owned()))?;
    let response = crate::sidecar::SidecarHttp::with_timeout(TIMEOUT)
        .pinned(generation)
        .put(ROUTE)
        .json(&body)
        .send()
        .await
        .map_err(|e| GeneralError::Unavailable(e.to_string()))?;
    let status = response.status();
    let value: Value = response
        .json()
        .await
        .map_err(|e| GeneralError::Unavailable(e.to_string()))?;
    if status.as_u16() == STATUS_UNPROCESSABLE {
        return Err(rules::from_unprocessable(&value));
    }
    if !status.is_success() {
        return Err(GeneralError::Unavailable(format!(
            "sidecar returned {status}"
        )));
    }
    if value.get(ENVELOPE_SUCCESS).and_then(Value::as_bool) != Some(true) {
        let error = value
            .get(ENVELOPE_ERROR)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        tracing::warn!(target: LOG_TARGET, %error, "general settings PUT refused");
        return Err(
            if PERSIST_FAILED_PREFIXES
                .iter()
                .any(|prefix| error.starts_with(prefix))
            {
                GeneralError::Storage(error)
            } else {
                GeneralError::Unavailable(error)
            },
        );
    }
    crate::thread_safety::global::general_data(&value)
        .cloned()
        .ok_or_else(|| GeneralError::Unavailable("unexpected sidecar response".to_owned()))
}

#[cfg(test)]
#[path = "general_tests.rs"]
mod tests;
