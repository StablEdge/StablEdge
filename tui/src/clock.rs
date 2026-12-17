//! 对话列表里的「更新」列：今天写时刻，昨天写「昨天」，更早写月-日（稿 02）。

use chrono::{DateTime, Local, NaiveDate, TimeZone};
use serde_json::Value;

/// 秒和毫秒的分界：比它大的数按毫秒算（1e11 秒已是公元 5000 年后）。
const MILLIS_ABOVE: i64 = 100_000_000_000;

/// 宿主给的更新时间：毫秒 / 秒时间戳，或 RFC 3339 字符串。认不出就 None。
pub fn parse(value: &Value) -> Option<DateTime<Local>> {
    if let Some(n) = value.as_i64() {
        let ms = if n > MILLIS_ABOVE { n } else { n * 1000 };
        return Local.timestamp_millis_opt(ms).single();
    }
    let text = value.as_str()?;
    if let Ok(n) = text.parse::<i64>() {
        return parse(&Value::from(n));
    }
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.with_timezone(&Local))
}

/// 相对今天的短标签。
pub fn label(at: DateTime<Local>, today: NaiveDate) -> String {
    let day = at.date_naive();
    if day == today {
        at.format("%H:%M").to_string()
    } else if today.pred_opt() == Some(day) {
        t!("tui:chat.threads.yesterday")
    } else {
        at.format("%m-%d").to_string()
    }
}

/// `parse` + `label`，按现在的本地日期；认不出时空串。
pub fn updated(value: &Value) -> String {
    parse(value)
        .map(|at| label(at, Local::now().date_naive()))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn millis_seconds_and_text_agree() {
        let ms = parse(&json!(1_764_000_000_000_i64)).unwrap();
        assert_eq!(parse(&json!(1_764_000_000_i64)), Some(ms));
        assert_eq!(parse(&json!("1764000000000")), Some(ms));
        let text = ms.to_rfc3339();
        assert_eq!(parse(&json!(text)), Some(ms));
        assert_eq!(parse(&json!("昨天")), None);
        assert_eq!(parse(&Value::Null), None);
    }

    #[test]
    fn label_is_relative_to_today() {
        let at = Local.with_ymd_and_hms(2025, 11, 24, 14, 52, 0).unwrap();
        let day = |d| NaiveDate::from_ymd_opt(2025, 11, d).unwrap();
        assert_eq!(label(at, day(24)), "14:52");
        assert_eq!(label(at, day(25)), crate::t!("tui:chat.threads.yesterday"));
        assert_eq!(label(at, day(28)), "11-24");
    }
}
