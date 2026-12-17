//! 把一个已启用插件的静态卡和动态卡缓存合成前端要的 [`PluginStarterCard`]。纯函数：
//! 读图由调用方注入（`load_image`），便于测试。

use std::collections::HashSet;

use super::view::{
    PluginStarterBackgroundView, PluginStarterCard, PluginStarterCardSource,
    PluginStarterLayerView, PluginStarterViewInfo,
};
use crate::plugin::manifest::{
    PluginContributions, PluginI18nLanguage, PluginI18nStarterCard, PluginManifest,
    PluginStarterAction, PluginStarterBackground, PluginStarterBackgroundLayer,
    PluginStarterCardContribution, PluginStarterCardView, MAX_STARTER_CARDS,
};
use crate::plugin::registry::PluginRecord;
use crate::plugin::registry_permissions::PERMISSION_AGENT_TRIGGER;

/// 动态卡缓存里对本次请求仍然有效的那一份。
#[derive(Debug, Clone, Default)]
pub struct DynamicStarterCards {
    pub cards: Vec<PluginStarterCardContribution>,
    pub expires_at: Option<i64>,
}

/// 与前端 `pickI18nEntry` 相同：精确 locale → 只比语言 → `default_locale` → 无。
pub fn pick_i18n_language<'a>(
    manifest: &'a PluginManifest,
    locale: &str,
) -> Option<&'a PluginI18nLanguage> {
    let i18n = manifest.i18n.as_ref()?;
    let language_only = locale.split('-').next().unwrap_or(locale);
    i18n.languages
        .iter()
        .find(|entry| entry.locale == locale)
        .or_else(|| {
            i18n.languages
                .iter()
                .find(|entry| entry.locale == language_only)
        })
        .or_else(|| {
            i18n.languages
                .iter()
                .find(|entry| entry.locale == i18n.default_locale)
        })
}

/// 插件展示名：i18n display_name → display_name → name。示例卡与对话包裹共用。
pub fn plugin_name(manifest: &PluginManifest, language: Option<&PluginI18nLanguage>) -> String {
    [
        language.map(|entry| entry.display_name.as_str()),
        manifest.display_name.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|name| !name.is_empty())
    .unwrap_or(manifest.name.as_str())
    .to_owned()
}

/// 第一个已授予 `agent.trigger` 的工作区；清单没请求这项权限时一律 `None`。
pub fn trigger_workspace(record: &PluginRecord) -> Option<String> {
    if !record.manifest.has_capability(PERMISSION_AGENT_TRIGGER) {
        return None;
    }
    record
        .workspace_permissions
        .iter()
        .find(|state| state.permission == PERMISSION_AGENT_TRIGGER && state.granted)
        .map(|state| state.workspace_id.clone())
}

/// send 卡能不能出、能不能发（用户 11-18 定）：清单申请了 `agent.trigger`，并且
/// - 有工作区的插件：用户在至少一个工作区授予了；
/// - 没有工作区的插件：这项授权按工作区记录，它永远拿不到，申请了就放行。
///
/// 只用于示例卡：点卡的是主窗口里的用户（插件页面和 Worker 调不到这条 Tauri 命令），发出去的是
/// 用户消息。插件自己发起的消息仍由 `plugin::workspace::agent_origin` 按工作区授权复核，不受这里影响。
pub fn starter_send_allowed(record: &PluginRecord) -> bool {
    record.manifest.has_capability(PERMISSION_AGENT_TRIGGER)
        && (record.manifest.effective_workspaces().is_empty()
            || trigger_workspace(record).is_some())
}

/// 与前端 `hasDeclaredIcon` 同一口径：声明了 `icon` 且 `resources` 里有这个资源。
pub fn has_declared_icon(manifest: &PluginManifest) -> bool {
    let Some(icon) = manifest.icon.as_ref() else {
        return false;
    };
    manifest
        .contributions
        .as_ref()
        .is_some_and(|contributions| {
            contributions
                .resources
                .iter()
                .any(|resource| resource.id == icon.resource_id)
        })
}

/// 色标等距分布。
pub fn gradient_css(angle: u16, stops: &[String]) -> String {
    let last = stops.len().saturating_sub(1).max(1);
    let parts: Vec<String> = stops
        .iter()
        .enumerate()
        .map(|(index, stop)| format!("{stop} {}%", index * 100 / last))
        .collect();
    format!("linear-gradient({angle}deg, {})", parts.join(", "))
}

fn layer_view(
    layer: &PluginStarterBackgroundLayer,
    load_image: &mut impl FnMut(&str) -> Option<String>,
) -> Option<PluginStarterLayerView> {
    Some(match layer {
        PluginStarterBackgroundLayer::Image(path) => PluginStarterLayerView::Image {
            url: load_image(path)?,
        },
        PluginStarterBackgroundLayer::Gradient(gradient) => PluginStarterLayerView::Gradient {
            angle: gradient.angle,
            stops: gradient.stops.clone(),
            css: gradient_css(gradient.angle, &gradient.stops),
        },
        PluginStarterBackgroundLayer::Color(color) => PluginStarterLayerView::Color {
            color: color.clone(),
        },
    })
}

/// 任何一层读不出来（图被改、超限、动图）就整个背景不要，卡照常显示。
fn background_view(
    background: &PluginStarterBackground,
    load_image: &mut impl FnMut(&str) -> Option<String>,
) -> Option<PluginStarterBackgroundView> {
    let light = layer_view(&background.light, load_image)?;
    let dark = match background.dark.as_ref() {
        Some(layer) => Some(layer_view(layer, load_image)?),
        None => None,
    };
    Some(PluginStarterBackgroundView {
        light,
        dark,
        position: background.position.unwrap_or_default(),
    })
}

/// 「查看」按钮：文字按 i18n `view_label` → 清单 `label`；图标读不出来只丢图标，按钮照常显示。
fn view_info(
    view: &PluginStarterCardView,
    translated: Option<&PluginI18nStarterCard>,
    load_image: &mut impl FnMut(&str) -> Option<String>,
) -> PluginStarterViewInfo {
    PluginStarterViewInfo {
        label: translated
            .and_then(|text| text.view_label.clone())
            .or_else(|| view.label.clone()),
        icon_url: view.icon.as_deref().and_then(&mut *load_image),
        size: view.size_or_default(),
    }
}

/// priority 大的在前；`sort_by_key` 是稳定排序，相同的保持声明顺序。
fn by_priority(
    source: PluginStarterCardSource,
    cards: &[PluginStarterCardContribution],
) -> Vec<(PluginStarterCardSource, &PluginStarterCardContribution)> {
    let mut sorted: Vec<_> = cards.iter().collect();
    sorted.sort_by_key(|card| std::cmp::Reverse(card.priority.unwrap_or(0)));
    sorted.into_iter().map(|card| (source, card)).collect()
}

/// 同一插件内：动态卡在前、静态卡在后，各自按 priority 从大到小（相同保持原顺序）；
/// 动态卡与静态卡同 id 时只留动态卡；不满足 [`starter_send_allowed`] 的 send 卡不出现（用户
/// 11-18 定，免得点了才知道不能用），空出的位置由后面的卡补上；最多 [`MAX_STARTER_CARDS`] 张。
pub fn resolve_plugin_cards(
    record: &PluginRecord,
    locale: &str,
    dynamic: &DynamicStarterCards,
    mut load_image: impl FnMut(&str) -> Option<String>,
) -> Vec<PluginStarterCard> {
    let manifest = &record.manifest;
    let Some(contributions) = manifest.contributions.as_ref() else {
        return Vec::new();
    };
    let language = pick_i18n_language(manifest, locale);
    let name = plugin_name(manifest, language);
    let trigger_workspace_id = trigger_workspace(record);
    let can_send = starter_send_allowed(record);
    let plugin_has_icon = has_declared_icon(manifest);
    let mut ordered = by_priority(PluginStarterCardSource::Dynamic, &dynamic.cards);
    ordered.extend(by_priority(
        PluginStarterCardSource::Static,
        &contributions.starter_cards,
    ));

    let mut seen = HashSet::new();
    ordered
        .into_iter()
        .filter(|(_, card)| seen.insert(card.id.as_str()))
        .filter(|(_, card)| can_send || card.action_or_default() != PluginStarterAction::Send)
        .take(MAX_STARTER_CARDS)
        .map(|(source, card)| {
            let translated = (source == PluginStarterCardSource::Static)
                .then(|| language.and_then(|entry| entry.starter_cards.get(&card.id)))
                .flatten();
            let label = translated.map_or(card.label.as_str(), |text| text.label.as_str());
            let prompt = translated
                .and_then(|text| text.prompt.as_deref())
                .or(card.prompt.as_deref())
                .unwrap_or(label);
            let action = card.action_or_default();
            PluginStarterCard {
                plugin_id: record.plugin_id.clone(),
                plugin_name: name.clone(),
                plugin_has_icon,
                plugin_installed_at: record.installed_at,
                card_id: card.id.clone(),
                label: label.to_owned(),
                prompt: prompt.to_owned(),
                action,
                declared_action: action,
                can_send,
                trigger_workspace_id: trigger_workspace_id.clone(),
                priority: card.priority.unwrap_or(0),
                source,
                expires_at: (source == PluginStarterCardSource::Dynamic)
                    .then_some(dynamic.expires_at)
                    .flatten(),
                background: card
                    .background
                    .as_ref()
                    .and_then(|background| background_view(background, &mut load_image)),
                chip: card.chip.clone(),
                view: card
                    .view
                    .as_ref()
                    .map(|view| view_info(view, translated, &mut load_image)),
            }
        })
        .collect()
}

/// 先找动态卡缓存（与列表同一份），再找清单静态卡。
pub fn find_card(
    contributions: &PluginContributions,
    dynamic: &DynamicStarterCards,
    card_id: &str,
) -> Option<PluginStarterCardContribution> {
    dynamic
        .cards
        .iter()
        .chain(&contributions.starter_cards)
        .find(|card| card.id == card_id)
        .cloned()
}

/// send 卡点击时交回前端的正文：与列表同一套解析（含 i18n），卡不在当前列表里就是 `None`。
pub fn send_prompt(
    record: &PluginRecord,
    locale: &str,
    dynamic: &DynamicStarterCards,
    card_id: &str,
) -> Option<String> {
    resolve_plugin_cards(record, locale, dynamic, |_| None)
        .into_iter()
        .find(|card| card.card_id == card_id && card.action == PluginStarterAction::Send)
        .map(|card| card.prompt)
}

#[cfg(test)]
#[path = "resolve_tests.rs"]
pub(crate) mod tests;
