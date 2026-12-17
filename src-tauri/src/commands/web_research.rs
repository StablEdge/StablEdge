//! 联网调研偏好（总开关 + 引擎）Tauri commands。

use crate::commands::error::{CommandResult, SerializableError};
use crate::settings_core::web_research::{self as core_prefs, WebResearchError, WebResearchPatch};
use crate::settings_core::SettingsInitiator;
use crate::state::{AccountScopeToken, AppState};
use crate::web_research::{load_prefs, WebResearchPrefs};
use serde::{Deserialize, Serialize};
use tauri::State;

pub mod codes {
    pub const PREFS_FAILED: &str = "WEB_RESEARCH_PREFS_FAILED";
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WebResearchPrefsResponse {
    pub enabled: bool,
    pub engine: String,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WebResearchPrefsUpdate {
    pub enabled: bool,
    pub engine: String,
}

fn to_response(prefs: WebResearchPrefs) -> WebResearchPrefsResponse {
    WebResearchPrefsResponse {
        enabled: prefs.enabled,
        engine: prefs.engine,
    }
}

#[tauri::command]
#[specta::specta]
pub fn web_research_prefs_get(
    state: State<'_, AppState>,
) -> CommandResult<WebResearchPrefsResponse> {
    Ok(to_response(load_prefs(&state.user_root())))
}

#[tauri::command]
#[specta::specta]
pub fn web_research_prefs_set(
    state: State<'_, AppState>,
    prefs: WebResearchPrefsUpdate,
    scope_token: AccountScopeToken,
) -> CommandResult<WebResearchPrefsResponse> {
    const OP: &str = "web_research_prefs_set";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard_sync(&state, &scope_token, OP)?;
    let failed = |err: &dyn std::fmt::Display| {
        SerializableError::internal(codes::PREFS_FAILED, format!("{OP} failed: {err}"))
    };
    let ctx = crate::host::context().map_err(|err| failed(&err))?;
    // 和终端共用一份写入（落最新版本号、值变了才写盘并发 settings_changed）。
    let patch = WebResearchPatch {
        enabled: Some(prefs.enabled),
        engine: Some(prefs.engine),
    };
    let next = core_prefs::apply(ctx, &state.user_root(), &patch, SettingsInitiator::Desktop)
        .map_err(|err| match err {
            WebResearchError::Invalid { detail, .. } => failed(&detail),
            WebResearchError::Storage(reason) => failed(&reason),
        })?;
    Ok(to_response(next))
}
