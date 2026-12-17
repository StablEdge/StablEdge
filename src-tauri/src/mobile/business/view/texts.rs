//! 宿主侧文案：投影里要翻译的几处（工具显示名、通用标题、状态行）按宿主界面语言取，纯终端宿主
//! 没有前端也能算出与桌面同样的文字。不另写文案表，读的就是前端的语言包（只读）：
//!
//! - `chat` 命名空间：终端客户端已编译期嵌入（tui/build.rs `NAMESPACES` 含 chat），直接用
//!   `stabledge_tui_client::i18n::tf_in`，不再嵌一份。它的回落链是「该语言 → zh-CN → 键名」，
//!   前端是「该语言 → en-US → zh-CN」（扩展语言）并跳过空串；两边只在缺键 / 空值时才分岔，
//!   15 种语言里这里用到的键都齐全，由 mobile_fixtures 的完整性测试守住。
//! - `common` 命名空间（只用 `toolName.*`）：终端客户端没嵌，这里 `include_str!` 嵌 15 种语言的
//!   common.json，首次用到时解析；回落链照前端 src/i18n/index.ts `buildFallbackLng`，空串跳过
//!   （`returnEmptyString: false`）。
//!
//! 前端缺键时 `t` 返回键名本身（`parseMissingKeyHandler`）；这里返回 `None`，由调用方按 TS 的 `||`
//! 链往下取（键都齐全时两边一致）。

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;
use stabledge_tui_client::i18n::{resolve_locale, tf_in, DEFAULT_LOCALE};

/// `chat:` 命名空间前缀（tui 的键带命名空间）。
const CHAT_NAMESPACE: &str = "chat:";
const EN_US: &str = "en-US";
/// 回落到 en-US 再到 zh-CN 的扩展语言（src/i18n/index.ts `buildFallbackLng`）；其余只回落 zh-CN。
const EXTENDED_LOCALES: &[&str] = &[
    "es-ES", "fr-FR", "pt-BR", "de-DE", "ru-RU", "ar-EG", "ko-KR", "ja-JP", "bn-BD", "ms-MY",
    "th-TH",
];

macro_rules! common_bundle {
    ($locale:literal) => {
        (
            $locale,
            include_str!(concat!(
                "../../../../../src/i18n/locales/",
                $locale,
                "/common.json"
            )),
        )
    };
}

/// 15 种语言的 common.json（与 src/i18n/locales 目录一致）。
const COMMON_BUNDLES: &[(&str, &str)] = &[
    common_bundle!("zh-CN"),
    common_bundle!("zh-TW"),
    common_bundle!("zh-HK"),
    common_bundle!("en-US"),
    common_bundle!("es-ES"),
    common_bundle!("fr-FR"),
    common_bundle!("pt-BR"),
    common_bundle!("de-DE"),
    common_bundle!("ru-RU"),
    common_bundle!("ar-EG"),
    common_bundle!("ko-KR"),
    common_bundle!("ja-JP"),
    common_bundle!("bn-BD"),
    common_bundle!("ms-MY"),
    common_bundle!("th-TH"),
];

type Table = HashMap<String, String>;

/// 语言 → 扁平键表（只收字符串值）。坏 JSON 当空表：缺的键按回落链与 `None` 处理。
fn common_tables() -> &'static HashMap<&'static str, Table> {
    static TABLES: OnceLock<HashMap<&'static str, Table>> = OnceLock::new();
    TABLES.get_or_init(|| {
        let parse = |raw: &str| -> Table {
            let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
                return Table::new();
            };
            let strings = map.into_iter().filter_map(|(key, value)| match value {
                Value::String(text) => Some((key, text)),
                _ => None,
            });
            strings.collect()
        };
        COMMON_BUNDLES
            .iter()
            .map(|(locale, raw)| (*locale, parse(raw)))
            .collect()
    })
}

/// 投影用的文案口：选定一种语言（宿主界面语言），按需翻译。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Texts {
    locale: &'static str,
}

impl Default for Texts {
    fn default() -> Self {
        Self {
            locale: DEFAULT_LOCALE,
        }
    }
}

impl Texts {
    /// 任意语言标签（`en`、`zh_TW`、`ja-JP`…）→ 支持的语言；认不出按 zh-CN（同前端 `mapLocaleTag`）。
    pub fn for_locale(tag: &str) -> Self {
        Self {
            locale: resolve_locale(tag),
        }
    }

    pub fn locale(&self) -> &'static str {
        self.locale
    }

    /// `tChat(key, params)`：`{{name}}` 插值。缺键或空值为 `None`。
    pub fn chat(&self, key: &str, params: &[(&str, &str)]) -> Option<String> {
        let full = format!("{CHAT_NAMESPACE}{key}");
        let text = tf_in(self.locale, &full, params);
        (!text.is_empty() && text != full).then_some(text)
    }

    /// `tNs("common", key)`：按前端回落链取第一个非空值；都没有为 `None`。
    pub fn common(&self, key: &str) -> Option<String> {
        let tables = common_tables();
        self.fallback_chain()
            .into_iter()
            .filter_map(|locale| tables.get(locale)?.get(key))
            .find(|text| !text.is_empty())
            .cloned()
    }

    /// src/i18n/index.ts `buildFallbackLng`：该语言 → （扩展语言再加 en-US）→ zh-CN，去重。
    fn fallback_chain(&self) -> Vec<&'static str> {
        let mut chain = vec![self.locale];
        if EXTENDED_LOCALES.contains(&self.locale) {
            chain.push(EN_US);
        }
        if self.locale != DEFAULT_LOCALE {
            chain.push(DEFAULT_LOCALE);
        }
        chain
    }
}
