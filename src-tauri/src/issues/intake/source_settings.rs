//! 外部平台来源（`IntakeSource::External`）的准入设置（0.4.7 §A2）：`IntakeSettings.sources`，
//! 键是 SourceId 字符串。新来源的开关、模式、白名单**只看**这里，不读全局 `mode` / `allowlist`；
//! 旧来源照旧只读原字段，两边互不覆盖。
//!
//! 白名单为空时按规格 `intake.default_allow` 放行（指派给我的外部单）；非空时只放行名单里的人
//! （`*` 放行任何人，比较不分大小写）。
//!
//! 本人在平台上的 id（`self_id`）不是设置项：绑定 probe 时写进 `issue_sync_binding.options_json`
//!（决策 3），判定前由 [`attach_self_id`] 填进内存里的设置，不存进设置 JSON、不回前端。

use super::constants::LIST_MAX_ITEMS;
use super::settings::{IntakeSettings, WILDCARD};
use super::types::{IntakeMode, IntakeSource};
use crate::issues::codes::{IssueError, IssueResult, ISSUE_INVALID_INPUT};
#[cfg(not(feature = "me"))]
use crate::issues::platform::ext_constants::OPT_SELF_ID;
use crate::issues::platform::SourceId;
#[cfg(not(feature = "me"))]
use crate::issues::sync::bindings;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceSetting {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_mode")]
    pub mode: IntakeMode,
    /// 发起人白名单（平台上的发起人 id）；空 = 按规格 `default_allow`。
    #[serde(default)]
    pub allow: Vec<String>,
    /// 本人在这个来源上的 id（见模块说明）；空 = 还不知道，不按本人过滤。
    #[serde(skip)]
    pub self_id: String,
}

fn default_mode() -> IntakeMode {
    IntakeMode::Observe
}

impl Default for SourceSetting {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: default_mode(),
            allow: Vec::new(),
            self_id: String::new(),
        }
    }
}

/// 规整：键必须是能解析的外部来源 id；白名单去空白、去重、限条数。
pub fn clean(
    input: &BTreeMap<String, SourceSetting>,
) -> IssueResult<BTreeMap<String, SourceSetting>> {
    let mut out = BTreeMap::new();
    for (key, setting) in input {
        let Some(id) = SourceId::parse(key.trim()) else {
            return Err(IssueError::new(
                ISSUE_INVALID_INPUT,
                format!("「{key}」不是外部来源"),
            ));
        };
        let mut allow: Vec<String> = setting
            .allow
            .iter()
            .map(|who| who.trim().to_owned())
            .filter(|who| !who.is_empty())
            .collect();
        allow.sort();
        allow.dedup();
        if allow.len() > LIST_MAX_ITEMS {
            return Err(IssueError::new(
                ISSUE_INVALID_INPUT,
                format!("白名单最多 {LIST_MAX_ITEMS} 项"),
            ));
        }
        out.insert(
            id.as_str().to_owned(),
            SourceSetting {
                enabled: setting.enabled,
                mode: setting.mode,
                allow,
                self_id: String::new(),
            },
        );
    }
    Ok(out)
}

fn setting_of(settings: &IntakeSettings, id: SourceId) -> Option<&SourceSetting> {
    settings.sources.get(id.as_str())
}

/// 开关：没写的来源按关（失败即关闭）。
pub fn enabled(settings: &IntakeSettings, id: SourceId) -> bool {
    setting_of(settings, id).is_some_and(|s| s.enabled)
}

/// 白名单判定（见模块说明）。
pub fn allows(settings: &IntakeSettings, id: SourceId, actor: &str) -> bool {
    let allow = setting_of(settings, id)
        .map(|s| s.allow.as_slice())
        .unwrap_or_default();
    if allow.is_empty() {
        return id.spec().intake.default_allow;
    }
    let actor = actor.trim();
    allow
        .iter()
        .any(|who| who == WILDCARD || who.eq_ignore_ascii_case(actor))
}

/// 判定前把绑定选项里的 `self_id` 填进这个来源的设置（只对外部平台来源、且设置里有这一项时）。
pub fn attach_self_id(
    conn: &Connection,
    settings: &mut IntakeSettings,
    source: IntakeSource,
) -> IssueResult<()> {
    let IntakeSource::External(id) = source else {
        return Ok(());
    };
    let Some(setting) = settings.sources.get_mut(id.as_str()) else {
        return Ok(());
    };
    // 绑定（含 probe 得到的本人 id）在任务同步的绑定表里，只在团队版；Me 档没有外部来源的接入，
    // `self_id` 保持为空（门禁按「还不知道本人」处理）。
    #[cfg(not(feature = "me"))]
    {
        let options = bindings::get(conn, id.as_str())?.map(|b| b.options);
        setting.self_id = options
            .and_then(|o| o.get(OPT_SELF_ID).map(|v| v.trim().to_owned()))
            .unwrap_or_default();
    }
    #[cfg(feature = "me")]
    {
        let _ = conn;
        setting.self_id.clear();
    }
    Ok(())
}

/// 本人在这个外部来源上的 id；还不知道时 `None`。
pub fn self_id(settings: &IntakeSettings, id: SourceId) -> Option<String> {
    setting_of(settings, id)
        .map(|s| s.self_id.trim().to_owned())
        .filter(|me| !me.is_empty())
}

/// 这个来源的模式：外部平台看 `sources[id].mode`（没写按 observe），其余看全局。
pub fn mode_for(settings: &IntakeSettings, source: IntakeSource) -> IntakeMode {
    if let IntakeSource::External(id) = source {
        return setting_of(settings, id).map_or(default_mode(), |s| s.mode);
    }
    settings.mode
}
