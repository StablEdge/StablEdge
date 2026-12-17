//! 全局默认安全档：宿主是唯一写入入口（docs/mode/手机安全档契约.md §7.11，方案 A）。
//!
//! 真相源仍是 sidecar 的 `agent_safety_confirmation_enabled`。宿主在 sidecar 就绪后 GET 一次
//! 作为缓存；写入时持 [`WRITE_LOCK`] PUT sidecar，成功后 revision +1 并广播
//! `reason="global_changed"`、`conversation_id=null`。
use super::write::{MobileOrigin, WriteError};
use super::{
    broadcast, store, with_cache, with_cache_mut, Initiator, Level, Reason, Source, StateView,
    ThreadSafetyChangedPayload, THREAD_SAFETY_GLOBAL_PUT_TIMEOUT, WRITE_LOCK,
};
use crate::state::AppState;

const SETTINGS_GENERAL: &str = "/api/v1/settings/general";
const FIELD: &str = "agent_safety_confirmation_enabled";

fn client(generation: u64) -> crate::sidecar::SidecarHttp {
    crate::sidecar::SidecarHttp::with_timeout(THREAD_SAFETY_GLOBAL_PUT_TIMEOUT).pinned(generation)
}

async fn current_generation(state: &AppState) -> Result<u64, String> {
    state
        .sidecar_generation
        .read()
        .await
        .ok_or_else(|| "sidecar is not ready".to_owned())
}

/// 从 `{success, data:{agent_safety_confirmation_enabled}}` 里取值。
pub(crate) fn parse_enabled(body: &serde_json::Value) -> Option<bool> {
    if body.get("success").and_then(serde_json::Value::as_bool) != Some(true) {
        return None;
    }
    body.get("data")?.get(FIELD)?.as_bool()
}

/// 从 `{success, data}` 信封里取整份 `data`（终端桥 `settings.safety` 只读展示用）。
pub(crate) fn general_data(body: &serde_json::Value) -> Option<&serde_json::Value> {
    if body.get("success").and_then(serde_json::Value::as_bool) != Some(true) {
        return None;
    }
    body.get("data").filter(|data| data.is_object())
}

/// 发一次请求，回 HTTP 成功时的整个信封。
async fn fetch(
    method: reqwest::Method,
    generation: u64,
    body: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let mut builder = client(generation).request(method, SETTINGS_GENERAL);
    if let Some(body) = body {
        builder = builder.json(&body);
    }
    let response = builder.send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    let value: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("sidecar returned {status}"));
    }
    Ok(value)
}

async fn request(
    method: reqwest::Method,
    generation: u64,
    body: Option<serde_json::Value>,
) -> Result<bool, String> {
    let value = fetch(method, generation, body).await?;
    parse_enabled(&value).ok_or_else(|| "unexpected sidecar response".to_owned())
}

/// 只读：GET 一次 sidecar 的通用设置，回 `data`（不进缓存、不广播）。
pub(crate) async fn read_general(state: &AppState) -> Result<serde_json::Value, String> {
    let generation = current_generation(state).await?;
    let value = fetch(reqwest::Method::GET, generation, None).await?;
    general_data(&value)
        .cloned()
        .ok_or_else(|| "unexpected sidecar response".to_owned())
}

pub(crate) async fn read_sidecar(state: &AppState) -> Result<Level, String> {
    let generation = current_generation(state).await?;
    request(reqwest::Method::GET, generation, None)
        .await
        .map(Level::from_enabled)
}

/// 缓存与 sidecar 不同时更新缓存、revision +1、广播（`initiator="host"`）。须持 [`WRITE_LOCK`]。
fn adopt_locked(
    state: &AppState,
    level: Level,
    initiator: Initiator,
    mobile: Option<&MobileOrigin>,
) -> Result<bool, WriteError> {
    let changed = with_cache(state, |cache| cache.global_level != Some(level));
    if !changed {
        return Ok(false);
    }
    let bumped = store::bump_only(&state.user_root());
    // 首次读到（缓存里还没有值）也算变化：之前按 confirm 展示，广播后各端换成真值。
    // 事务失败时 sidecar 已是新值：仍更新缓存、不广播，返回 STORAGE_FAILED（§7.2 末段）。
    let payload = with_cache_mut(|cache| {
        cache.global_level = Some(level);
        let revision = bumped.as_ref().ok().copied()?;
        cache.revision = revision;
        Some(ThreadSafetyChangedPayload {
            revision,
            initiator,
            reason: Reason::GlobalChanged,
            global_level: level,
            conversation_id: None,
            level: None,
            source: None,
            expires_at: None,
            device_id: mobile.map(|m| m.device_id.clone()),
            device_name: mobile.map(|m| m.device_name.clone()),
        })
    });
    match (payload, bumped) {
        (Some(payload), _) => {
            broadcast(&payload);
            Ok(true)
        }
        (None, Err(error)) => {
            tracing::warn!(target: "thread_safety", %error, "revision bump failed for global change");
            Err(WriteError::Storage(error.to_string()))
        }
        (None, Ok(_)) => Ok(true),
    }
}

/// sidecar 就绪（启动、重启、换账号）后读一次；读失败只记日志，缓存保持原样。
pub(crate) async fn refresh(state: &AppState) {
    let level = match read_sidecar(state).await {
        Ok(level) => level,
        Err(error) => {
            tracing::warn!(target: "thread_safety", %error, "could not read global safety default");
            return;
        }
    };
    let _guard = WRITE_LOCK.lock().await;
    if let Err(error) = adopt_locked(state, level, Initiator::Host, None) {
        tracing::warn!(target: "thread_safety", ?error, "adopt global safety default failed");
    }
}

/// 后台读一次；`AppState` 经 [`crate::host::try_app_state`] 取，尚未就绪时只记日志。
pub(crate) fn spawn_refresh() {
    crate::runtime::spawn_background(async move {
        match crate::host::try_app_state() {
            Some(state) => refresh(state).await,
            None => tracing::warn!(target: "thread_safety", "app state not ready; skip refresh"),
        }
    });
}

/// 全局默认的唯一写入函数（桌面命令与手机帧共用）。
pub(crate) async fn set_global(
    state: &AppState,
    level: Level,
    initiator: Initiator,
    mobile: Option<MobileOrigin>,
) -> Result<StateView, WriteError> {
    let _guard = WRITE_LOCK.lock().await;
    let generation = current_generation(state)
        .await
        .map_err(WriteError::Global)?;
    // 先 GET 对比：有人绕过宿主改了 sidecar 时，先按 host 广播一次再继续（§7.11 第 4 条）。
    match request(reqwest::Method::GET, generation, None).await {
        Ok(enabled) => {
            adopt_locked(state, Level::from_enabled(enabled), Initiator::Host, None)?;
        }
        Err(error) => tracing::debug!(target: "thread_safety", %error, "pre-write GET failed"),
    }
    if with_cache(state, |cache| cache.global_level == Some(level)) {
        return Ok(with_cache(state, |cache| cache.global_view()));
    }
    let body = serde_json::json!({ FIELD: level.enabled() });
    let written = request(reqwest::Method::PUT, generation, Some(body))
        .await
        .map_err(|error| {
            tracing::warn!(target: "thread_safety", %error, "global safety PUT failed");
            WriteError::Global(error)
        })?;
    if written != level.enabled() {
        return Err(WriteError::Global("sidecar did not apply the value".into()));
    }
    adopt_locked(state, level, initiator, mobile.as_ref())?;
    Ok(with_cache(state, |cache| {
        let mut view = cache.global_view();
        view.source = Source::Global;
        view
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_general_envelope() {
        let ok = serde_json::json!({"success": true, "data": {FIELD: false, "max_iterations": 3}});
        assert_eq!(parse_enabled(&ok), Some(false));
        let failed = serde_json::json!({"success": false, "error": "x"});
        assert_eq!(parse_enabled(&failed), None);
        let missing = serde_json::json!({"success": true, "data": {}});
        assert_eq!(parse_enabled(&missing), None);
    }

    #[test]
    fn general_data_needs_a_successful_object() {
        let ok = serde_json::json!({"success": true, "data": {"approval_timeout_seconds": 120}});
        assert_eq!(
            general_data(&ok),
            Some(&serde_json::json!({"approval_timeout_seconds": 120}))
        );
        let failed = serde_json::json!({"success": false, "data": {}});
        assert_eq!(general_data(&failed), None);
        let not_object = serde_json::json!({"success": true, "data": 3});
        assert_eq!(general_data(&not_object), None);
    }
}
