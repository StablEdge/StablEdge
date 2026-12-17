//! `skill.set_enabled`：技能启停（主体在 `commands::skills::toggle_core`，图形版命令共用）。

use serde_json::Value;

use super::super::capabilities_shape::kinds;
use super::super::protocol::{required_str, BridgeResult};
use super::{enabled_param, host_error, notify_changed, to_json, views, write_guard};
use crate::commands::skills::toggle_core;
use crate::state::AppState;

/// scope 守卫里记的操作名（区别于图形版命令）。
const OP_SET_ENABLED: &str = "tui_skill_set_enabled";
const PARAM_NAME: &str = "name";
const FIELD_NAME: &str = "name";

pub(super) async fn set_enabled(state: &AppState, params: &Value) -> BridgeResult {
    let name = required_str(params, PARAM_NAME)?;
    let enabled = enabled_param(params)?;
    {
        let _guard = write_guard(state, OP_SET_ENABLED).await?;
        toggle_core::toggle_db(state, name, enabled).map_err(host_error)?;
    }
    toggle_core::push_disabled(state).await;
    notify_changed(kinds::SKILL, Some(name));
    let rows = crate::commands::skills::db::skill_db_list_inner(state)
        .await
        .map_err(host_error)?;
    let row = rows
        .iter()
        .map(to_json)
        .find(|row| row.get(FIELD_NAME).and_then(Value::as_str) == Some(name))
        .unwrap_or_else(|| serde_json::json!({ FIELD_NAME: name, "enabled": enabled }));
    Ok(views::skill_item(&row))
}
