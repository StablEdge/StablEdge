//! 联网调研偏好（方案 C N9）：总开关与搜索引擎，落盘在账号目录的偏好文件（`web_research::prefs`）。
//! 图形版命令 `web_research_prefs_set` 和终端 `settings.web_research.set` 都调 [`apply`]。
//!
//! 调用方负责持账号写锁、核对过 scope 令牌。值没变就不写盘、不通知；写成功后发
//! `settings_changed(web_research)`，图形版设置页和终端面板据此重读。

use std::path::Path;

use super::{notify, SettingsInitiator};
use crate::host::context::HostContext;
use crate::tui_bridge::protocol_settings_write::sections;
use crate::web_research::{
    load_prefs, save_prefs, WebResearchPrefs, PREFS_SCHEMA_VERSION, SUPPORTED_ENGINES,
};

/// 字段名（终端协议与 `settings_changed.fields`）。
pub(crate) mod fields {
    pub(crate) const ENABLED: &str = "enabled";
    pub(crate) const ENGINE: &str = "engine";
}

/// 引擎不在可选范围里（`detail`）。
const DETAIL_UNKNOWN_ENGINE: &str = "unsupported search engine";

/// 部分更新：`None` = 不改。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct WebResearchPatch {
    pub(crate) enabled: Option<bool>,
    pub(crate) engine: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WebResearchError {
    Invalid {
        field: &'static str,
        detail: &'static str,
    },
    /// 写偏好文件失败：底层原因（可能含路径，只进日志）。
    Storage(String),
}

/// 当前偏好（文件不在或读坏了就是默认值）。
pub(crate) fn read(user_root: &Path) -> WebResearchPrefs {
    load_prefs(user_root)
}

/// 合并补丁并找出真变了的字段（纯函数）。写入的一律落最新版本号：用户的明确选择不再被引擎迁移改掉。
pub(crate) fn merge(
    current: &WebResearchPrefs,
    patch: &WebResearchPatch,
) -> Result<(WebResearchPrefs, Vec<&'static str>), WebResearchError> {
    let mut next = current.clone();
    let mut changed = Vec::new();
    if let Some(enabled) = patch.enabled {
        if enabled != current.enabled {
            changed.push(fields::ENABLED);
        }
        next.enabled = enabled;
    }
    if let Some(engine) = &patch.engine {
        if !SUPPORTED_ENGINES.contains(&engine.as_str()) {
            return Err(WebResearchError::Invalid {
                field: fields::ENGINE,
                detail: DETAIL_UNKNOWN_ENGINE,
            });
        }
        if *engine != current.engine {
            changed.push(fields::ENGINE);
        }
        next.engine = engine.clone();
    }
    next.schema_version = PREFS_SCHEMA_VERSION;
    Ok((next, changed))
}

/// 部分更新并落盘，回写入后的偏好。
pub(crate) fn apply(
    ctx: &HostContext,
    user_root: &Path,
    patch: &WebResearchPatch,
    initiator: SettingsInitiator,
) -> Result<WebResearchPrefs, WebResearchError> {
    let current = read(user_root);
    let (next, changed) = merge(&current, patch)?;
    if changed.is_empty() {
        return Ok(current);
    }
    save_prefs(user_root, &next).map_err(WebResearchError::Storage)?;
    notify::changed(ctx, sections::WEB_RESEARCH, &changed, initiator);
    Ok(next)
}

#[cfg(test)]
#[path = "web_research_tests.rs"]
mod tests;
