//! manifest v3 新对话示例卡（`starter_cards` / `starter_provider` / i18n 里的卡片文字）的安装校验。
//!
//! 动态卡（`starter.list` 的返回）复用同一套规则：卡片本身不合规就整张丢掉，只有背景不合规时
//! 丢掉背景、卡照常显示（见 `plugin::starter`）。这里只看清单；图片的文件头、大小、动图在
//! `plugin::starter::image` 按字节核对。「查看」浮层（`view`）同理：静态卡不合规拒装，动态卡只丢 `view`。

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use super::limits::{
    MAX_STARTER_CARDS, MAX_STARTER_GRADIENT_ANGLE, MAX_STARTER_LABEL_CHARS,
    MAX_STARTER_METHOD_CHARS, MAX_STARTER_PROMPT_CHARS, MAX_STARTER_REFRESH_SECONDS,
    MAX_STARTER_VIEW_LABEL_CHARS, MAX_STARTER_VIEW_REF_BYTES, MIN_STARTER_REFRESH_SECONDS,
    STARTER_GRADIENT_STOPS, STARTER_IMAGE_EXTENSIONS, STARTER_METHOD_PREFIX,
    STARTER_PRIORITY_RANGE, STARTER_VIEW_MAX_HEIGHT, STARTER_VIEW_MAX_WIDTH,
    STARTER_VIEW_MIN_HEIGHT, STARTER_VIEW_MIN_WIDTH,
};
use super::path_rules::{safe_payload_path, valid_local_id};
use super::validate_v3_chat_chips::chat_chip_ids;
use super::{
    ManifestError, PluginContributions, PluginManifest, PluginStarterAction,
    PluginStarterBackground, PluginStarterBackgroundLayer, PluginStarterCardContribution,
    PluginStarterCardView, PluginStarterGradient, PluginWindowSize,
};

const FIELD_CARDS: &str = "contributions.starter_cards";
const FIELD_BACKGROUND: &str = "contributions.starter_cards.background";
const FIELD_PROVIDER: &str = "contributions.starter_provider";
const FIELD_VIEW: &str = "contributions.starter_cards.view";
const HEX_COLOR_LEN: usize = 7;

/// `starter.` 开头的方法名，字符集与 `topbar.*` 相同。
pub(crate) fn valid_starter_method(value: &str) -> bool {
    value.len() > STARTER_METHOD_PREFIX.len()
        && value.len() <= MAX_STARTER_METHOD_CHARS
        && value.starts_with(STARTER_METHOD_PREFIX)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

/// 卡片标题：单行纯文本。
fn valid_label(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= MAX_STARTER_LABEL_CHARS
        && !value.chars().any(char::is_control)
}

/// 正文：允许换行和制表，其余控制字符一律不收。
fn valid_prompt(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= MAX_STARTER_PROMPT_CHARS
        && !value
            .chars()
            .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
}

/// 只收 `#RRGGBB`。
pub(crate) fn valid_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == HEX_COLOR_LEN && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

fn valid_gradient(gradient: &PluginStarterGradient) -> bool {
    gradient.angle <= MAX_STARTER_GRADIENT_ANGLE
        && STARTER_GRADIENT_STOPS.contains(&gradient.stops.len())
        && gradient.stops.iter().all(|stop| valid_hex_color(stop))
}

/// 包内图片路径：`payload/` 下、已列入签名 `files`、扩展名是 PNG / JPEG / WebP。
/// 只收 `/` 分隔；`safe_payload_path` 拒绝带 `:` 的段和 `..`，`http(s):`、`data:`、`file:`
/// 因此都进不来。
pub(crate) fn valid_starter_image_path(path: &str, files: &BTreeMap<String, String>) -> bool {
    !path.contains('\\')
        && safe_payload_path(path)
        && files.contains_key(path)
        && Path::new(path)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                STARTER_IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
            })
}

pub(crate) fn valid_starter_background(
    background: &PluginStarterBackground,
    files: &BTreeMap<String, String>,
) -> bool {
    background.layers().all(|layer| match layer {
        PluginStarterBackgroundLayer::Image(path) => valid_starter_image_path(path, files),
        PluginStarterBackgroundLayer::Gradient(gradient) => valid_gradient(gradient),
        PluginStarterBackgroundLayer::Color(color) => valid_hex_color(color),
    })
}

/// 「查看」按钮文字：单行纯文本，去掉首尾空白后不为空。
fn valid_view_label(value: &str) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= MAX_STARTER_VIEW_LABEL_CHARS
        && !value.chars().any(char::is_control)
}

/// 透传给页面的 `ref`：按字节限长，不收控制字符。
fn valid_view_ref(value: &str) -> bool {
    value.len() <= MAX_STARTER_VIEW_REF_BYTES && !value.chars().any(char::is_control)
}

fn valid_view_size(size: PluginWindowSize) -> bool {
    (STARTER_VIEW_MIN_WIDTH..=STARTER_VIEW_MAX_WIDTH).contains(&size.width)
        && (STARTER_VIEW_MIN_HEIGHT..=STARTER_VIEW_MAX_HEIGHT).contains(&size.height)
}

/// 「查看」浮层：`workspace` 是本清单声明的，图标路径规则同背景图（文件头在
/// `plugin::starter::package` 按字节核对），文字、`ref`、尺寸在上下限内。静态卡与动态卡共用。
pub(crate) fn valid_starter_view(view: &PluginStarterCardView, manifest: &PluginManifest) -> bool {
    manifest
        .effective_workspaces()
        .iter()
        .any(|workspace| workspace.id == view.workspace)
        && view.label.as_deref().is_none_or(valid_view_label)
        && view
            .icon
            .as_deref()
            .is_none_or(|icon| valid_starter_image_path(icon, &manifest.files))
        && view.reference.as_deref().is_none_or(valid_view_ref)
        && view.size.is_none_or(valid_view_size)
}

/// 卡片本身（不含背景）。`invoke` 必须带同一清单声明的 worker 和 `starter.*` 方法，
/// 其他动作不许带 worker / method；`insert` 必须带同一清单声明的 `chip`，其他动作不许带。
pub(crate) fn valid_starter_card_body(
    card: &PluginStarterCardContribution,
    worker_ids: &HashSet<&str>,
    chip_ids: &HashSet<&str>,
) -> bool {
    let invoke = card.action_or_default() == PluginStarterAction::Invoke;
    let insert = card.action_or_default() == PluginStarterAction::Insert;
    valid_local_id(&card.id)
        && valid_label(&card.label)
        && card.prompt.as_deref().is_none_or(valid_prompt)
        && card
            .priority
            .is_none_or(|priority| STARTER_PRIORITY_RANGE.contains(&priority))
        && invoke == card.worker.is_some()
        && invoke == card.method.is_some()
        && card
            .worker
            .as_deref()
            .is_none_or(|worker| worker_ids.contains(worker))
        && card.method.as_deref().is_none_or(valid_starter_method)
        && insert == card.chip.is_some()
        && card
            .chip
            .as_deref()
            .is_none_or(|chip| chip_ids.contains(chip))
}

impl PluginManifest {
    pub(super) fn validate_v3_starter(
        &self,
        contributions: &PluginContributions,
        worker_ids: &HashSet<&str>,
    ) -> Result<(), ManifestError> {
        if contributions.starter_cards.len() > MAX_STARTER_CARDS {
            return Err(ManifestError::InvalidField(FIELD_CARDS));
        }
        let chip_ids = chat_chip_ids(self);
        let mut card_ids = HashSet::new();
        for card in &contributions.starter_cards {
            if !card_ids.insert(card.id.as_str())
                || !valid_starter_card_body(card, worker_ids, &chip_ids)
            {
                return Err(ManifestError::InvalidField(FIELD_CARDS));
            }
            if card
                .background
                .as_ref()
                .is_some_and(|background| !valid_starter_background(background, &self.files))
            {
                return Err(ManifestError::InvalidField(FIELD_BACKGROUND));
            }
            if card
                .view
                .as_ref()
                .is_some_and(|view| !valid_starter_view(view, self))
            {
                return Err(ManifestError::InvalidField(FIELD_VIEW));
            }
        }
        if let Some(provider) = contributions.starter_provider.as_ref() {
            if !worker_ids.contains(provider.worker.as_str())
                || !valid_starter_method(&provider.method)
                || provider.refresh_seconds.is_some_and(|seconds| {
                    !(MIN_STARTER_REFRESH_SECONDS..=MAX_STARTER_REFRESH_SECONDS).contains(&seconds)
                })
            {
                return Err(ManifestError::InvalidField(FIELD_PROVIDER));
            }
        }
        self.validate_starter_i18n(&card_ids)
    }

    /// `i18n.languages[].starter_cards` 只能翻译清单里有的卡，文字上限与原文相同。
    fn validate_starter_i18n(&self, card_ids: &HashSet<&str>) -> Result<(), ManifestError> {
        let Some(i18n) = self.i18n.as_ref() else {
            return Ok(());
        };
        for language in &i18n.languages {
            for (card_id, text) in &language.starter_cards {
                if !card_ids.contains(card_id.as_str())
                    || !valid_label(&text.label)
                    || text
                        .prompt
                        .as_deref()
                        .is_some_and(|prompt| !valid_prompt(prompt))
                    || text
                        .view_label
                        .as_deref()
                        .is_some_and(|label| !valid_view_label(label))
                {
                    return Err(ManifestError::I18nInvalid(format!(
                        "starter_cards.{card_id} in {}",
                        language.locale
                    )));
                }
            }
        }
        Ok(())
    }
}
