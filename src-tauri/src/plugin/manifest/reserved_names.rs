//! 插件名保留名单：插件名会出现在窗口标题前缀（「插件名 · 」）、个人信息条与一级导航，
//! 不能借它冒充应用本身、宿主窗口或系统安全界面。
//!
//! 只在安装 / 升级路径生效（见 `installer`），已安装的插件不追溯；内置随附与
//! 通过官方公钥验签的包豁免。

use super::{ManifestError, PluginManifest};

/// 规范化后与之相同、或以之开头 / 结尾都拒绝：应用名与系统安全类窗口名。
const RESERVED_NAME_AFFIXES: &[&str] = &[
    "StablEdge",
    "StablEdge Island",
    "StablEdge 岛",
    "安全确认",
    "Windows 安全中心",
    "Windows Security",
    "用户账户控制",
    "用户帐户控制",
    "User Account Control",
    "任务管理器",
    "Task Manager",
    "系统设置",
    "系统偏好设置",
    "System Settings",
    "System Preferences",
    "钥匙串访问",
    "Keychain Access",
];

/// 只拒绝规范化后完全相同：宿主窗口短词与容易误伤的通用词（如 Finder 会误伤 Pathfinder）。
const RESERVED_NAME_EXACT: &[&str] = &[
    "设置",
    "插件",
    "技能",
    "知识库",
    "登录",
    "Settings",
    "Plugin",
    "Plugins",
    "Skills",
    "Knowledge Base",
    "Login",
    "Sign in",
    "Finder",
];

/// 规范化时整体去掉的分隔符（空白另行处理）。
const NAME_SEPARATORS: &[char] = &[
    '·', '・', '･', '‧', '•', '-', '_', '.', '。', '、', '–', '—',
];

const FULLWIDTH_ASCII_START: u32 = 0xFF01;
const FULLWIDTH_ASCII_END: u32 = 0xFF5E;
const FULLWIDTH_ASCII_OFFSET: u32 = 0xFEE0;
const IDEOGRAPHIC_SPACE: char = '\u{3000}';

/// 去首尾空白、全角 ASCII 转半角、小写折叠、去空白与常见分隔符。
///
/// 仓库没有 NFKC 依赖，这里只覆盖冒充最常用的全角与分隔符变体。
pub(crate) fn normalize_plugin_name(value: &str) -> String {
    value
        .trim()
        .chars()
        .map(|character| {
            let code = character as u32;
            if (FULLWIDTH_ASCII_START..=FULLWIDTH_ASCII_END).contains(&code) {
                char::from_u32(code - FULLWIDTH_ASCII_OFFSET).unwrap_or(character)
            } else if character == IDEOGRAPHIC_SPACE {
                ' '
            } else {
                character
            }
        })
        .flat_map(char::to_lowercase)
        .filter(|character| !character.is_whitespace() && !NAME_SEPARATORS.contains(character))
        .collect()
}

/// 返回命中的保留名（原文），未命中返回 `None`。
pub(crate) fn matched_reserved_name(value: &str) -> Option<&'static str> {
    let normalized = normalize_plugin_name(value);
    if normalized.is_empty() {
        return None;
    }
    RESERVED_NAME_AFFIXES
        .iter()
        .find(|reserved| {
            let reserved = normalize_plugin_name(reserved);
            normalized.starts_with(&reserved) || normalized.ends_with(&reserved)
        })
        .or_else(|| {
            RESERVED_NAME_EXACT
                .iter()
                .find(|reserved| normalized == normalize_plugin_name(reserved))
        })
        .copied()
}

impl PluginManifest {
    /// 所有对用户展示的插件名：`name`、`display_name`、各语言 `display_name`。
    fn displayed_names(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.name.as_str())
            .chain(self.display_name.as_deref())
            .chain(
                self.i18n
                    .iter()
                    .flat_map(|i18n| i18n.languages.iter())
                    .map(|language| language.display_name.as_str()),
            )
    }

    pub fn ensure_unreserved_names(&self) -> Result<(), ManifestError> {
        match self.displayed_names().find_map(matched_reserved_name) {
            Some(reserved) => Err(ManifestError::ReservedName(reserved.to_owned())),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn affix_names_reject_equal_prefix_and_suffix() {
        for value in [
            "StablEdge",
            "StablEdge Helper",
            "My StablEdge",
            "Windows 安全中心",
            "假冒任务管理器",
        ] {
            assert!(matched_reserved_name(value).is_some(), "{value}");
        }
    }

    #[test]
    fn near_variants_are_normalized_before_matching() {
        for value in [
            "ＳｔａｂｌＥｄｇｅ",
            "  stabledge  ",
            "Stabl Edge",
            "STABLEDGE·岛",
            "Stabl-Edge_Island",
            "Task\u{3000}Manager",
            "ＳＥＴＴＩＮＧＳ",
            "知识 库",
        ] {
            assert!(matched_reserved_name(value).is_some(), "{value}");
        }
    }

    #[test]
    fn exact_only_names_allow_longer_ordinary_names() {
        for value in [
            "翻译插件",
            "主题设置",
            "Markdown 技能",
            "Plugin Settings Sync",
            "Pathfinder",
            "Fun-ASR Studio",
            "IndexTTS Studio",
            "Obsidian Notes",
            "PC Control",
            "System Performance Monitor",
            "QQ Docs",
            "灵感便签",
            "任务看板",
            "Worker OCR Example",
            "Workspace Example",
        ] {
            assert_eq!(matched_reserved_name(value), None, "{value}");
        }
        assert_eq!(matched_reserved_name("插件"), Some("插件"));
        assert_eq!(matched_reserved_name("Finder"), Some("Finder"));
    }

    #[test]
    fn manifest_checks_every_displayed_name() {
        let mut value = super::super::tests::v3_manifest();
        let manifest: PluginManifest = serde_json::from_value(value.clone()).unwrap();
        assert!(manifest.ensure_unreserved_names().is_ok());
        value["i18n"] = serde_json::json!({
            "default_locale": "zh-CN",
            "languages": [{"locale": "zh-CN", "label": "简体中文", "display_name": "用户账户控制"}]
        });
        let manifest: PluginManifest = serde_json::from_value(value).unwrap();
        assert!(matches!(
            manifest.ensure_unreserved_names(),
            Err(ManifestError::ReservedName(name)) if name == "用户账户控制"
        ));
    }
}
