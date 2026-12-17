//! 自动起的名字和显示名：新服务商、新模型的标识（同 `meSchemaFields.ts`），服务商按界面语言的
//! 显示名（同 `meProviderName.ts`）。由 [`super::core`] 一并导出。

use serde_json::Value;

use super::core::text;
use super::wire::fields as f;

/// 新供应商的标识：取预设 id 规整成小写，重了加 `-2`、`-3`（同 `meSchemaFields.ts::suggestProviderId`）。
pub fn suggest_provider_id(base: &str, taken: &[String]) -> String {
    const MAX: usize = 60;
    let mut id = String::new();
    for c in base.to_lowercase().chars() {
        let ok = c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
        if ok {
            id.push(c);
        } else if !id.ends_with('-') {
            id.push('-');
        }
    }
    let id: String = id
        .trim_start_matches(|c: char| !c.is_ascii_alphanumeric())
        .chars()
        .take(MAX)
        .collect();
    let base = if id.is_empty() {
        "provider".to_owned()
    } else {
        id
    };
    if !taken.contains(&base) {
        return base;
    }
    (2..)
        .map(|n| format!("{base}-{n}"))
        .find(|candidate| !taken.contains(candidate))
        .unwrap_or(base)
}

/// 上游模型名 → 模型标识（同 `suggestModelId`）。
pub fn suggest_model_id(upstream: &str) -> String {
    let mut out = String::new();
    for c in upstream.trim().chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-') {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.chars().take(100).collect()
}

/// 按界面语言取显示名（同 `meProviderName.ts`）：名字是自动带出的（空、等于 id、等于预设任一语种的名字）
/// 就取预设当前语种的名字；没有预设的自定义类型没起名时用类型名；其余是用户起的名字，原样显示。
pub fn provider_name(provider: &Value, preset: Option<&Value>, type_label: Option<&str>) -> String {
    let name = text(provider, f::NAME).trim();
    let id = text(provider, f::ID);
    if let Some(preset) = preset {
        let names = preset[f::DISPLAY_NAMES].as_object();
        let label = text(preset, f::LABEL);
        let auto = name.is_empty()
            || name == id
            || name == label
            || names.is_some_and(|all| all.values().any(|v| v.as_str() == Some(name)));
        if auto {
            let local = names
                .and_then(|all| all.get(crate::i18n::current_locale()))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            return local
                .or(Some(label).filter(|s| !s.is_empty()))
                .unwrap_or(id)
                .to_owned();
        }
    }
    let unnamed = name.is_empty() || name == text(provider, f::TYPE);
    if let Some(label) = type_label.filter(|label| unnamed && !label.is_empty()) {
        return label.to_owned();
    }
    let shown = if name.is_empty() { id } else { name };
    shown.to_owned()
}
