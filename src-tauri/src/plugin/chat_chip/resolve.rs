//! 按 locale 把一个已启用插件声明的包裹合成前端要的 [`PluginChatChipDecl`] / [`PluginChatChip`]。
//! 纯函数：图标与附件由调用方读好传进来，便于测试。

use super::view::{
    PluginChatChip, PluginChatChipAttachment, PluginChatChipDecl, PluginChatChipOpenView,
    PluginChatChipOverrides,
};
use crate::plugin::manifest::{
    PluginChatChipContribution, PluginChatChipOpenKind, PluginI18nLanguage, PluginManifest,
};
use crate::plugin::registry::PluginRecord;
use crate::plugin::starter::resolve::{pick_i18n_language, plugin_name};
use crate::plugin::trust::{TRUST_BUILTIN, TRUST_OFFICIAL};

/// 已签名 = 官方签名或随应用内置；其他（用户批准的未签名包、开发预览）一律「未验证」。
pub fn is_verified(record: &PluginRecord) -> bool {
    matches!(record.trust_level.as_str(), TRUST_OFFICIAL | TRUST_BUILTIN)
}

/// 签名清单里的发布者；空白时为 `None`。
pub fn publisher(manifest: &PluginManifest) -> Option<String> {
    let value = manifest.publisher.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

/// 本插件声明的全部包裹（没有 contributions 时为空）。
pub fn declared_chips(manifest: &PluginManifest) -> &[PluginChatChipContribution] {
    manifest
        .contributions
        .as_ref()
        .map(|contributions| contributions.chat_chips.as_slice())
        .unwrap_or_default()
}

/// 本语言的标题与说明；缺的回退清单原文（同示例卡）。
fn localized_text(
    language: Option<&PluginI18nLanguage>,
    chip: &PluginChatChipContribution,
) -> (String, Option<String>) {
    let translated = language.and_then(|entry| entry.chat_chips.get(&chip.id));
    let title = translated.map_or(chip.title.as_str(), |text| text.title.as_str());
    let description = translated
        .and_then(|text| text.description.as_deref())
        .or(chip.description.as_deref());
    (title.to_owned(), description.map(str::to_owned))
}

fn open_view(chip: &PluginChatChipContribution) -> PluginChatChipOpenView {
    chip.open.as_ref().map_or(
        PluginChatChipOpenView {
            kind: PluginChatChipOpenKind::None,
            id: None,
        },
        |open| PluginChatChipOpenView {
            kind: open.kind,
            id: open.id.clone(),
        },
    )
}

/// 放入时要复制的包内文件：overrides 给了 `files` 就整体替换清单 `content.files`。
pub fn chip_files<'a>(
    chip: &'a PluginChatChipContribution,
    overrides: &'a PluginChatChipOverrides,
) -> &'a [String] {
    overrides
        .files
        .as_deref()
        .unwrap_or_else(|| chip.static_files())
}

/// 列表项。
pub fn chip_decl(
    record: &PluginRecord,
    locale: &str,
    chip: &PluginChatChipContribution,
    icon_data_url: Option<String>,
) -> PluginChatChipDecl {
    let manifest = &record.manifest;
    let language = pick_i18n_language(manifest, locale);
    let (title, description) = localized_text(language, chip);
    PluginChatChipDecl {
        plugin_id: record.plugin_id.clone(),
        plugin_name: plugin_name(manifest, language),
        verified: is_verified(record),
        publisher: publisher(manifest),
        chip_id: chip.id.clone(),
        title,
        description,
        icon_data_url,
        open: open_view(chip),
    }
}

/// 可以直接放进输入框的包裹；`overrides` 已由调用方校验过。
pub fn resolved_chip(
    record: &PluginRecord,
    locale: &str,
    chip: &PluginChatChipContribution,
    overrides: &PluginChatChipOverrides,
    icon_data_url: Option<String>,
    attachments: Vec<PluginChatChipAttachment>,
) -> PluginChatChip {
    let decl = chip_decl(record, locale, chip, icon_data_url);
    let static_text = chip
        .content
        .as_ref()
        .and_then(|content| content.text.clone());
    PluginChatChip {
        label: overrides
            .label
            .clone()
            .unwrap_or_else(|| decl.title.clone()),
        reference: overrides.reference.clone(),
        text: overrides.text.clone().or(static_text),
        attachments,
        plugin_id: decl.plugin_id,
        plugin_name: decl.plugin_name,
        verified: decl.verified,
        publisher: decl.publisher,
        chip_id: decl.chip_id,
        title: decl.title,
        description: decl.description,
        icon_data_url: decl.icon_data_url,
        open: decl.open,
    }
}
