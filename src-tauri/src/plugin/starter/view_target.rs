//! 「查看」浮层打开前在宿主这边找卡（契约 starter-card-view §2 open 第 1～4 步）：卡片、
//! workspace 和 `ref` 都从当前列表（静态卡 + 动态卡缓存）里取，前端只交插件、卡片 id 和来源。

use super::provider::{cache_key, StarterCache};
use super::resolve::{resolve_plugin_cards, DynamicStarterCards};
use super::view::PluginStarterCardSource;
use crate::plugin::codes;
use crate::plugin::manifest::{PluginContributions, PluginStarterCardView};
use crate::plugin::registry::PluginRecord;

/// 注册表里插件启用时的状态值。
pub const ENABLED: &str = "enabled";

/// 打开「查看」浮层失败的原因；`code()` 是交给前端的错误码（`docs/error-codes.md` §95）。
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum StarterViewOpenError {
    #[error("starter card is not in the current list")]
    CardNotFound,
    #[error("starter card does not declare a view")]
    NotDeclared,
    #[error("plugin is not installed or not enabled")]
    PluginDisabled,
    #[error("starter view session could not be opened")]
    OpenFailed,
}

impl StarterViewOpenError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::CardNotFound => codes::PLUGIN_STARTER_VIEW_CARD_NOT_FOUND,
            Self::NotDeclared => codes::PLUGIN_STARTER_VIEW_NOT_DECLARED,
            Self::PluginDisabled => codes::PLUGIN_STARTER_VIEW_PLUGIN_DISABLED,
            Self::OpenFailed => codes::PLUGIN_STARTER_VIEW_OPEN_FAILED,
        }
    }
}

/// 已启用且声明了示例卡（静态卡或 `starter_provider`）的插件贡献；否则 `None`。
pub fn enabled_contributions(record: &PluginRecord) -> Option<&PluginContributions> {
    (record.status == ENABLED)
        .then_some(record.manifest.contributions.as_ref())
        .flatten()
        .filter(|contributions| contributions.has_starter_cards())
}

/// 动态卡当前快照（不比语言，见 [`StarterCache::latest`]）；插件没有 `starter_provider` 时为空。
pub fn dynamic_snapshot(
    user_scope: &str,
    record: &PluginRecord,
    now_ms: i64,
) -> DynamicStarterCards {
    let has_provider = record
        .manifest
        .contributions
        .as_ref()
        .is_some_and(|contributions| contributions.starter_provider.is_some());
    if !has_provider {
        return DynamicStarterCards::default();
    }
    StarterCache::global().latest(
        &cache_key(user_scope, &record.plugin_id),
        &record.version,
        now_ms,
    )
}

/// 按「卡片还在当前列表里 → 插件仍启用 → 卡片声明了 view」的顺序找出这张卡的 view。
/// 未安装按插件不可用处理。列表口径与 `plugin_starter_cards_list` 相同（去重、send 卡降级、
/// 最多 3 张），所以被挤出列表的卡也算不在。
pub fn find_starter_view(
    record: Option<&PluginRecord>,
    dynamic: &DynamicStarterCards,
    card_id: &str,
    source: PluginStarterCardSource,
    locale: &str,
) -> Result<PluginStarterCardView, StarterViewOpenError> {
    let record = record.ok_or(StarterViewOpenError::PluginDisabled)?;
    let listed = resolve_plugin_cards(record, locale, dynamic, |_| None)
        .into_iter()
        .any(|card| card.card_id == card_id && card.source == source);
    if !listed {
        return Err(StarterViewOpenError::CardNotFound);
    }
    let contributions =
        enabled_contributions(record).ok_or(StarterViewOpenError::PluginDisabled)?;
    let cards = match source {
        PluginStarterCardSource::Static => &contributions.starter_cards,
        PluginStarterCardSource::Dynamic => &dynamic.cards,
    };
    cards
        .iter()
        .find(|card| card.id == card_id)
        .and_then(|card| card.view.clone())
        .ok_or(StarterViewOpenError::NotDeclared)
}
