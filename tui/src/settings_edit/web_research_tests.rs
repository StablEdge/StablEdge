use serde_json::json;

use super::*;

#[test]
fn engine_cycles_through_host_engines() {
    let data =
        json!({"enabled": true, "engine": "baidu_html", "engines": ["baidu_html", "google_html"]});
    let rows = items(&data);
    assert_eq!(rows[0].edit, Edit::Toggle);
    assert_eq!(
        rows[1].edit,
        Edit::Choice(vec!["baidu_html".to_owned(), "google_html".to_owned()])
    );
    assert_eq!(rows[1].value, json!("baidu_html"));
    // 老宿主没给引擎表：轮换不出新值，宿主照旧校验。
    assert_eq!(items(&json!({}))[1].edit, Edit::Choice(Vec::new()));
}
