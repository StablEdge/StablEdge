//! 模型价格的一行说明（模型浮层右栏「价格」）：`输入 4 · 输出 16 CNY / 1M`。
//!
//! 和图形版 `pricingLines` 同一口径：只看每百万词元的输入、输出两档；缺失、空串、
//! 非数值的档不出（不能把「没有这档计费」画成「免费」）。目录直接给字符串时原样用。

use serde_json::Value;

const INPUT_KEY: &str = "price_per_million_input_tokens";
const OUTPUT_KEY: &str = "price_per_million_output_tokens";
const CURRENCY_KEY: &str = "currency";
/// 两档的显示名（语言键）。
const INPUT_LABEL: &str = "tui:chat.model.priceInput";
const OUTPUT_LABEL: &str = "tui:chat.model.priceOutput";

/// 单价：字符串或数字都认，去掉多余的 0（`6.50000000` → `6.5`）。
fn amount(v: Option<&Value>) -> Option<String> {
    let n = match v? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    if !n.is_finite() {
        return None;
    }
    let text = format!("{n:.6}");
    Some(text.trim_end_matches('0').trim_end_matches('.').to_owned())
}

pub fn label(pricing: Option<&Value>) -> Option<String> {
    let pricing = pricing?;
    if let Value::String(text) = pricing {
        return Some(text.clone()).filter(|t| !t.trim().is_empty());
    }
    let parts: Vec<String> = [(INPUT_LABEL, INPUT_KEY), (OUTPUT_LABEL, OUTPUT_KEY)]
        .into_iter()
        .filter_map(|(name, key)| {
            amount(pricing.get(key)).map(|a| format!("{} {a}", crate::i18n::t(name)))
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    let currency = pricing
        .get(CURRENCY_KEY)
        .and_then(Value::as_str)
        .unwrap_or_default();
    let unit = if currency.is_empty() {
        "/ 1M".to_owned()
    } else {
        format!("{currency} / 1M")
    };
    Some(format!("{} {unit}", parts.join(" · ")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn input_and_output_with_currency() {
        let p = json!({"pricing_mode": "per_token", "currency": "CNY",
            "price_per_million_input_tokens": "6.50000000",
            "price_per_million_output_tokens": 27});
        let expected = format!(
            "{} 6.5 · {} 27 CNY / 1M",
            crate::i18n::t(INPUT_LABEL),
            crate::i18n::t(OUTPUT_LABEL)
        );
        assert_eq!(label(Some(&p)), Some(expected));
    }

    #[test]
    fn missing_or_bad_tiers_are_skipped() {
        let p = json!({"currency": "USD", "price_per_million_input_tokens": "N/A",
            "price_per_million_output_tokens": "15"});
        let expected = format!("{} 15 USD / 1M", crate::i18n::t(OUTPUT_LABEL));
        assert_eq!(label(Some(&p)), Some(expected));
        assert_eq!(label(Some(&json!({"pricing_mode": "per_call"}))), None);
        assert_eq!(label(Some(&json!("按次计费"))).as_deref(), Some("按次计费"));
        assert_eq!(label(None), None);
    }
}
