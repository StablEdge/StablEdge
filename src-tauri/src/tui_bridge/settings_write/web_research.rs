//! `settings.web_research.get/set`（N9）：联网调研总开关与搜索引擎，写走
//! `settings_core::web_research::apply`（落账号目录的偏好文件，持账号写锁）。

use serde_json::{json, Value};

use super::{base, errors, pick, state, Kind};
use crate::host::context::HostContext;
use crate::settings_core::web_research::{
    self as core_prefs, fields as prefs_fields, WebResearchError, WebResearchPatch,
};
use crate::settings_core::SettingsInitiator;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};
use crate::tui_bridge::protocol_settings_write::{fields, methods};
use crate::tui_bridge::LOG_TARGET;
use crate::web_research::{WebResearchPrefs, SUPPORTED_ENGINES};

pub(super) const METHODS: [&str; 2] = [methods::WEB_RESEARCH_GET, methods::WEB_RESEARCH_SET];

const FIELDS: [(&str, Kind); 2] = [
    (prefs_fields::ENABLED, Kind::Bool),
    (prefs_fields::ENGINE, Kind::Text),
];

pub(super) async fn dispatch(ctx: &HostContext, method: &str, params: &Value) -> BridgeResult {
    let state = state(ctx)?;
    if method == methods::WEB_RESEARCH_GET {
        return Ok(shape(&core_prefs::read(&state.user_root())));
    }
    let wanted = pick(params, &FIELDS)?;
    let _guard = crate::tui_bridge::manage::write_guard(state, methods::WEB_RESEARCH_SET).await?;
    let root = state.user_root();
    let current = shape(&core_prefs::read(&root));
    if let Some(base) = base(params) {
        if base
            .iter()
            .any(|(field, value)| current.get(field).unwrap_or(&Value::Null) != value)
        {
            return Err(errors::stale(current));
        }
    }
    let patch = WebResearchPatch {
        enabled: wanted.get(prefs_fields::ENABLED).and_then(Value::as_bool),
        engine: wanted
            .get(prefs_fields::ENGINE)
            .and_then(Value::as_str)
            .map(str::to_owned),
    };
    let written =
        core_prefs::apply(ctx, &root, &patch, SettingsInitiator::Terminal).map_err(from_error)?;
    Ok(shape(&written))
}

/// 应答：`{enabled, engine, engines}`（`engines` 是可选引擎，按固定顺序）。
pub(super) fn shape(prefs: &WebResearchPrefs) -> Value {
    json!({
        prefs_fields::ENABLED: prefs.enabled,
        prefs_fields::ENGINE: prefs.engine,
        fields::ENGINES: SUPPORTED_ENGINES,
    })
}

pub(super) fn from_error(error: WebResearchError) -> BridgeError {
    match error {
        WebResearchError::Invalid { field, detail } => errors::invalid(field, detail),
        WebResearchError::Storage(reason) => {
            tracing::warn!(target: LOG_TARGET, %reason, "web research prefs persist failed");
            errors::write_failed()
        }
    }
}

#[cfg(test)]
#[path = "web_research_tests.rs"]
mod tests;
