//! 发消息时带的模型 / 档位 / 模式（bridgeModels.ts `parseSendSetting` / `applySendSetting`）：
//! 不认识的值直接拒绝，不换成默认值；写进对话设置与终端里切模型是同一条路
//! （`host_api::set_thread_model`），模式随这一轮交给终端 `turn.send`（同一份模式签名）。
use serde_json::Value;

use super::ack::{code, Fail};
use super::extras::{catalog_item, efforts_of, mobile_mode, tui_mode};
use super::Core;
use crate::tui_bridge::host_api;

/// 手机模式名（models.ts `MOBILE_MODES`）。
const MOBILE_MODES: &[&str] = &["agent", "complex", "chat", "plan", "task", "focus"];
/// 手机上不能切进去的模式（models.ts `DESKTOP_ONLY_MODES`）。
const DESKTOP_ONLY_MODES: &[&str] = &["focus"];

#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct SendSetting {
    pub(super) model: Option<String>,
    pub(super) effort_id: Option<String>,
    /// 手机模式名。
    pub(super) mode: Option<String>,
}

impl SendSetting {
    /// 交给 `turn.send` 的终端模式名。
    pub(super) fn tui_mode(&self) -> Option<String> {
        self.mode.as_deref().and_then(tui_mode).map(str::to_owned)
    }
}

fn given(body: &Value, key: &str) -> Option<String> {
    let value = body.get(key).filter(|value| !value.is_null())?;
    Some(value.as_str().unwrap_or("").to_owned())
}

/// models.ts `effortIdFor`：按显示文字，再按 id。
pub(super) fn effort_id_for(item: &Value, wanted: &str) -> Option<String> {
    let wanted = wanted.trim();
    let efforts = efforts_of(item);
    let by = |key: &str| {
        efforts
            .iter()
            .find(|effort| effort.get(key).and_then(Value::as_str) == Some(wanted))
            .and_then(|effort| effort.get("id").and_then(Value::as_str))
            .map(str::to_owned)
    };
    by("display_name").or_else(|| by("id"))
}

/// 对话当前的手机模式名（同 `conversationSetting().mode`）。
pub(super) async fn current_mode(thread_id: &str) -> &'static str {
    mobile_mode(host_api::thread_mode(thread_id).await)
}

pub(super) async fn parse(
    core: &mut Core,
    body: &Value,
    thread_id: Option<&str>,
) -> Result<SendSetting, Fail> {
    let mut setting = SendSetting::default();
    let catalog = core.caches.catalog().await;
    if let Some(key) = given(body, "model_key") {
        let key = key.trim().to_owned();
        if catalog_item(&catalog, &key).is_none() {
            return Err(Fail::new(code::BAD_REQUEST, "unknown model_key"));
        }
        setting.model = Some(key);
    }
    if let Some(effort) = given(body, "effort") {
        let key = match (&setting.model, thread_id) {
            (Some(key), _) => Some(key.clone()),
            (None, Some(thread_id)) => host_api::thread_model(thread_id)
                .await
                .ok()
                .and_then(|(model, _)| model),
            (None, None) => None,
        };
        let key = key.or_else(|| catalog.keys.first().cloned());
        let item = key.as_deref().and_then(|key| catalog_item(&catalog, key));
        let Some(effort_id) = item.and_then(|item| effort_id_for(item, &effort)) else {
            return Err(Fail::new(
                code::BAD_REQUEST,
                "effort does not belong to the model",
            ));
        };
        setting.model = key;
        setting.effort_id = Some(effort_id);
    }
    if let Some(mode) = body.get("mode").filter(|value| !value.is_null()) {
        let Some(mode) = mode.as_str().filter(|mode| MOBILE_MODES.contains(mode)) else {
            return Err(Fail::new(code::BAD_REQUEST, "unknown mode"));
        };
        let current = match thread_id {
            Some(thread_id) => Some(current_mode(thread_id).await),
            None => None,
        };
        if DESKTOP_ONLY_MODES.contains(&mode) && current != Some(mode) {
            return Err(Fail::new(
                code::REJECTED,
                "switch to this mode on the desktop",
            ));
        }
        setting.mode = Some(mode.to_owned());
    }
    Ok(setting)
}

/// 写进对话设置（模型 / 档位）；模式随这一轮发出。失败按宿主拒绝回执。
pub(super) async fn apply(thread_id: &str, setting: &SendSetting) -> Result<(), Fail> {
    let Some(model) = &setting.model else {
        return Ok(());
    };
    host_api::set_thread_model(thread_id, model, setting.effort_id.as_deref())
        .await
        .map_err(Fail::from)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn efforts_match_by_label_then_id() {
        let item = json!({ "key": "m", "thinking_efforts": [
            { "id": "low", "display_name": "快速" },
            { "id": "high", "display_name": "深入" },
        ]});
        assert_eq!(effort_id_for(&item, " 深入 ").as_deref(), Some("high"));
        assert_eq!(effort_id_for(&item, "low").as_deref(), Some("low"));
        assert_eq!(effort_id_for(&item, "max"), None);
    }

    #[test]
    fn tui_mode_follows_the_mobile_name() {
        let setting = SendSetting {
            mode: Some("complex".into()),
            ..SendSetting::default()
        };
        assert_eq!(setting.tui_mode().as_deref(), Some("agent_complex"));
        assert_eq!(SendSetting::default().tui_mode(), None);
    }

    #[test]
    fn given_ignores_null_and_keeps_non_strings_as_empty() {
        let body = json!({ "a": null, "b": 3, "c": "x" });
        assert_eq!(given(&body, "a"), None);
        assert_eq!(given(&body, "b").as_deref(), Some(""));
        assert_eq!(given(&body, "c").as_deref(), Some("x"));
    }
}
