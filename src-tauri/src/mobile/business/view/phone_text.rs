//! 发给手机的固定词句与标点（src/features/mobile-companion/bridgeText.ts）：词句一律从 chat 文案表取
//! （[`Texts::chat`]），这里只管缺键回落与按语言配标点，标点照 TS 原样移植。

use super::Texts;

/// 中文界面的语言前缀（bridgeText.ts `isZh`：`i18n.language.startsWith("zh")`）。
const ZH_PREFIX: &str = "zh";
const COLON_ZH: &str = "：";
const COLON_OTHER: &str = ": ";
const LIST_JOINER_ZH: &str = "、";
const LIST_JOINER_OTHER: &str = ", ";
const CLAUSE_JOINER_ZH: &str = "；";
const CLAUSE_JOINER_OTHER: &str = "; ";

/// bridgeText.ts L11 `phoneText`：宿主语言的 chat 文案；缺键或空值退回键名。
pub fn phone_text(texts: Texts, key: &str, params: &[(&str, &str)]) -> String {
    texts.chat(key, params).unwrap_or_else(|| key.to_owned())
}

/// bridgeText.ts L17 `isZh`。
fn is_zh(texts: Texts) -> bool {
    texts.locale().starts_with(ZH_PREFIX)
}

/// bridgeText.ts L20 `colon`。
pub fn colon(texts: Texts) -> &'static str {
    if is_zh(texts) {
        COLON_ZH
    } else {
        COLON_OTHER
    }
}

/// bridgeText.ts L23 `labeled`：内容为空时只留标签。
pub fn labeled(texts: Texts, label: &str, rest: &str) -> String {
    if rest.is_empty() {
        return label.to_owned();
    }
    format!("{label}{}{rest}", colon(texts))
}

/// bridgeText.ts L27 `quoted`：中文用书名号，其余语言用引号；标题为空返回空串。
pub fn quoted(texts: Texts, title: &str) -> String {
    match (title.is_empty(), is_zh(texts)) {
        (true, _) => String::new(),
        (false, true) => format!("「{title}」"),
        (false, false) => format!(" \"{title}\""),
    }
}

/// bridgeText.ts L30 `bracketed`。
pub fn bracketed(texts: Texts, text: &str) -> String {
    if is_zh(texts) {
        format!("（{text}）")
    } else {
        format!(" ({text})")
    }
}

/// bridgeText.ts L33 `listJoiner`。
pub fn list_joiner(texts: Texts) -> &'static str {
    if is_zh(texts) {
        LIST_JOINER_ZH
    } else {
        LIST_JOINER_OTHER
    }
}

/// bridgeText.ts L36 `clauseJoiner`。
pub fn clause_joiner(texts: Texts) -> &'static str {
    if is_zh(texts) {
        CLAUSE_JOINER_ZH
    } else {
        CLAUSE_JOINER_OTHER
    }
}
