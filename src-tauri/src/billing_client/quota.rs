//! 额度快照归一：与前端 `parseQuotaSnapshot`（`src/entities/quota/desktopEntitlement.ts`）同一口径。
//!
//! 金额（`budget` / `used` / `remaining` / `amount`）只认服务端下发的十进制字符串，原样保留、
//! 不转浮点；`remaining` 可以是负数（超额）。缺 `yyyymm` 或任一金额时整份不认（`None`）。
//! 模型明细里缺 `model_key` / `amount` 或用量为负的条目丢掉，`model_name` 缺省用 `model_key`。

use serde_json::{json, Map, Value};

use super::codes::quota as field;

/// 非空十进制字符串（去首尾空白）；数字一律不认，免得浮点舍入。
fn money(record: &Map<String, Value>, key: &str) -> Option<String> {
    record
        .get(key)?
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

/// 整数，或能解析成整数的字符串。
fn integer(record: &Map<String, Value>, key: &str) -> Option<i64> {
    match record.get(key)? {
        Value::Number(number) => number.as_i64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
}

fn text(record: &Map<String, Value>, key: &str) -> String {
    record
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn model_usage(value: &Value) -> Option<Value> {
    let record = value.as_object()?;
    let model_key = text(record, field::MODEL_KEY);
    let amount = money(record, field::AMOUNT)?;
    let total_tokens = integer(record, field::TOTAL_TOKENS).unwrap_or_default();
    if model_key.is_empty() || total_tokens < 0 {
        return None;
    }
    let model_name = Some(text(record, field::MODEL_NAME))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| model_key.clone());
    Some(json!({
        field::MODEL_KEY: model_key,
        field::MODEL_NAME: model_name,
        field::AMOUNT: amount,
        field::TOTAL_TOKENS: total_tokens,
    }))
}

/// 一份额度快照 → 归一后的 `{yyyymm, budget, used, remaining, unlimited, source, by_model}`；
/// 形状不对为 `None`。
pub(crate) fn quota_view(value: &Value) -> Option<Value> {
    let record = value.as_object()?;
    let yyyymm = integer(record, field::YYYYMM)?;
    let budget = money(record, field::BUDGET)?;
    let used = money(record, field::USED)?;
    let remaining = money(record, field::REMAINING)?;
    let by_model: Vec<Value> = record
        .get(field::BY_MODEL)
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(model_usage).collect())
        .unwrap_or_default();
    Some(json!({
        field::YYYYMM: yyyymm,
        field::BUDGET: budget,
        field::USED: used,
        field::REMAINING: remaining,
        field::UNLIMITED: record.get(field::UNLIMITED).and_then(Value::as_bool) == Some(true),
        field::SOURCE: text(record, field::SOURCE),
        field::BY_MODEL: by_model,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_stay_strings_and_bad_models_are_dropped() {
        let raw = json!({
            "yyyymm": 202611, "budget": "100.00000000", "used": " 120.5 ", "remaining": "-20.5",
            "unlimited": true, "source": "department",
            "by_model": [
                {"model_key": "m1", "amount": "1.25", "total_tokens": 10},
                {"model_key": "m2", "model_name": "M2", "amount": "2", "total_tokens": "7"},
                {"model_key": "", "amount": "1", "total_tokens": 1},
                {"model_key": "m3", "amount": 3, "total_tokens": 1},
                {"model_key": "m4", "amount": "1", "total_tokens": -1},
            ],
        });
        let view = quota_view(&raw).expect("valid snapshot");
        assert_eq!(view["used"], "120.5");
        assert_eq!(view["remaining"], "-20.5");
        assert_eq!(view["unlimited"], true);
        let models = view["by_model"].as_array().unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0]["model_name"], "m1");
        assert_eq!(models[1]["total_tokens"], 7);
    }

    #[test]
    fn numeric_money_or_missing_month_is_rejected() {
        let base = json!({"yyyymm": "202611", "budget": "1", "used": "0", "remaining": "1"});
        assert_eq!(quota_view(&base).unwrap()["yyyymm"], 202611);
        assert_eq!(quota_view(&base).unwrap()["unlimited"], false);
        let mut numeric = base.clone();
        numeric["budget"] = json!(1);
        assert!(quota_view(&numeric).is_none());
        let mut no_month = base;
        no_month.as_object_mut().unwrap().remove("yyyymm");
        assert!(quota_view(&no_month).is_none());
        assert!(quota_view(&Value::Null).is_none());
    }
}
