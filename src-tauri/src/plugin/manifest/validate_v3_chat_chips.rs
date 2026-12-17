//! manifest v3 对话包裹（`contributions.chat_chips` / i18n 里的包裹文字）的安装校验。
//!
//! 这里只看清单：id、文字长度、`open` 指向、资源路径（`payload/` 下、不越界、在签名 `files`
//! 里）。图标的文件头和资源的实际大小在 `plugin::chat_chip::package` 按包内文件核对。
//! 运行时 `plugin_chat_chip_resolve` 的 overrides 与动态 insert 复用同一套路径和文字规则。

use std::collections::{BTreeMap, HashSet};

use super::limits::{
    MAX_CHAT_CHIPS, MAX_CHAT_CHIP_DESCRIPTION_CHARS, MAX_CHAT_CHIP_FILES, MAX_CHAT_CHIP_TEXT_CHARS,
    MAX_CHAT_CHIP_TITLE_CHARS,
};
use super::path_rules::{safe_payload_path, valid_local_id};
use super::{
    ManifestError, PluginChatChipContribution, PluginChatChipOpen, PluginChatChipOpenKind,
    PluginContributions, PluginManifest,
};

const FIELD_CHIPS: &str = "contributions.chat_chips";
const FIELD_OPEN: &str = "contributions.chat_chips.open";

/// 本清单声明的全部包裹 id。
pub(crate) fn chat_chip_ids(manifest: &PluginManifest) -> HashSet<&str> {
    manifest
        .contributions
        .iter()
        .flat_map(|contributions| contributions.chat_chips.iter())
        .map(|chip| chip.id.as_str())
        .collect()
}

/// 包内资源路径：只收 `/` 分隔、`payload/` 开头、逐段不含 `.` / `..` / `:`（见
/// `safe_payload_path`），且已列入签名 `files`。`http(s):`、`data:`、绝对路径都进不来。
pub(crate) fn valid_chat_chip_resource_path(path: &str, files: &BTreeMap<String, String>) -> bool {
    !path.contains('\\') && safe_payload_path(path) && files.contains_key(path)
}

fn no_control_except_newlines(value: &str) -> bool {
    !value
        .chars()
        .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
}

/// 包裹标题：单行纯文本。
fn valid_title(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= MAX_CHAT_CHIP_TITLE_CHARS
        && !value.chars().any(char::is_control)
}

fn valid_description(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= MAX_CHAT_CHIP_DESCRIPTION_CHARS
        && no_control_except_newlines(value)
}

/// 随包裹发给模型的文字：允许换行和制表。
pub(crate) fn valid_chat_chip_text(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= MAX_CHAT_CHIP_TEXT_CHARS
        && no_control_except_newlines(value)
}

fn valid_open(open: &PluginChatChipOpen, contributions: &PluginContributions) -> bool {
    let id = open.id.as_deref();
    match open.kind {
        PluginChatChipOpenKind::None => id.is_none(),
        PluginChatChipOpenKind::Workspace => id.is_some_and(|id| {
            contributions
                .workspaces
                .iter()
                .any(|workspace| workspace.id == id)
        }),
        PluginChatChipOpenKind::Window => {
            id.is_some_and(|id| contributions.windows.iter().any(|window| window.id == id))
        }
        PluginChatChipOpenKind::Page => {
            id.is_some_and(|id| contributions.pages.iter().any(|page| page.id == id))
        }
    }
}

fn valid_chip_body(chip: &PluginChatChipContribution) -> bool {
    let files = chip.static_files();
    let mut seen = HashSet::new();
    valid_local_id(&chip.id)
        && valid_title(&chip.title)
        && chip.description.as_deref().is_none_or(valid_description)
        && chip
            .content
            .as_ref()
            .and_then(|content| content.text.as_deref())
            .is_none_or(valid_chat_chip_text)
        && files.len() <= MAX_CHAT_CHIP_FILES
        && files.iter().all(|path| seen.insert(path.as_str()))
}

fn resource_error(chip_id: &str, path: &str) -> ManifestError {
    ManifestError::ChatChipResourceInvalid(format!(
        "{chip_id}: {path}: must be a payload/ path listed in files"
    ))
}

impl PluginManifest {
    pub(super) fn validate_v3_chat_chips(
        &self,
        contributions: &PluginContributions,
    ) -> Result<(), ManifestError> {
        if contributions.chat_chips.len() > MAX_CHAT_CHIPS {
            return Err(ManifestError::InvalidField(FIELD_CHIPS));
        }
        let mut chip_ids = HashSet::new();
        for chip in &contributions.chat_chips {
            if !chip_ids.insert(chip.id.as_str()) || !valid_chip_body(chip) {
                return Err(ManifestError::InvalidField(FIELD_CHIPS));
            }
            if chip
                .open
                .as_ref()
                .is_some_and(|open| !valid_open(open, contributions))
            {
                return Err(ManifestError::InvalidField(FIELD_OPEN));
            }
            for path in chip.icon.iter().chain(chip.static_files()) {
                if !valid_chat_chip_resource_path(path, &self.files) {
                    return Err(resource_error(&chip.id, path));
                }
            }
        }
        self.validate_chat_chip_i18n(&chip_ids)
    }

    /// `i18n.languages[].chat_chips` 只能翻译清单里有的包裹，文字上限与原文相同。
    fn validate_chat_chip_i18n(&self, chip_ids: &HashSet<&str>) -> Result<(), ManifestError> {
        let Some(i18n) = self.i18n.as_ref() else {
            return Ok(());
        };
        for language in &i18n.languages {
            for (chip_id, text) in &language.chat_chips {
                if !chip_ids.contains(chip_id.as_str())
                    || !valid_title(&text.title)
                    || text
                        .description
                        .as_deref()
                        .is_some_and(|description| !valid_description(description))
                {
                    return Err(ManifestError::I18nInvalid(format!(
                        "chat_chips.{chip_id} in {}",
                        language.locale
                    )));
                }
            }
        }
        Ok(())
    }
}
