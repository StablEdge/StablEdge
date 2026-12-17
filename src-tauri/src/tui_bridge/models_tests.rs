use super::*;

fn efforts(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn catalog_item() -> Value {
    json!({
        "model_key": "m-fast",
        "display_name": "快模型",
        "description": "日常用",
        "icon": "ignored",
        "thinking_effort": { "id": "medium" },
        "thinking_efforts": [
            { "id": "low", "display_name": "低", "is_default": false },
            { "id": "medium", "display_name": "中", "is_default": false },
            { "id": "high", "display_name": "高" }
        ],
        "capabilities": {
            "is_multimodal": true,
            "context_window_tokens": 128000,
            "pricing": { "input": 1 },
            "access_scope": "enterprise",
            "provider_model_name": "not-forwarded"
        },
        "group": "通用"
    })
}

#[test]
fn shape_item_keeps_display_fields_and_marks_default_effort() {
    let shaped = shape_item(&catalog_item()).unwrap();
    assert_eq!(shaped["key"], "m-fast");
    assert_eq!(shaped["display_name"], "快模型");
    assert_eq!(shaped["description"], "日常用");
    assert_eq!(shaped["access_scope"], "enterprise");
    assert_eq!(shaped["group"], "通用");
    assert_eq!(shaped["capabilities"]["is_multimodal"], true);
    assert_eq!(shaped["capabilities"]["context_window_tokens"], 128000);
    assert_eq!(shaped["capabilities"]["pricing"]["input"], 1);
    assert!(shaped["capabilities"].get("provider_model_name").is_none());
    assert!(shaped.get("icon").is_none());
    let list = shaped["thinking_efforts"].as_array().unwrap();
    assert_eq!(list.len(), 3);
    assert_eq!(
        list[1],
        json!({"id": "medium", "display_name": "中", "is_default": true})
    );
    assert_eq!(list[2]["is_default"], false);
}

#[test]
fn shape_item_fills_gaps_and_skips_auto() {
    let shaped = shape_item(&json!({"model_key": "m-bare"})).unwrap();
    assert_eq!(shaped["display_name"], "m-bare");
    assert_eq!(shaped["description"], "");
    assert!(shaped["access_scope"].is_null());
    assert_eq!(shaped["thinking_efforts"], json!([]));
    assert_eq!(shaped["capabilities"]["is_multimodal"], false);
    assert!(shaped["capabilities"]["context_window_tokens"].is_null());
    assert!(shaped["capabilities"].get("pricing").is_none());
    assert!(shaped.get("group").is_none());
    assert!(shape_item(&json!({"model_key": "AUTO"})).is_none());
    assert!(shape_item(&json!({"display_name": "无 key"})).is_none());
}

#[test]
fn default_effort_falls_back_to_flagged_entry() {
    let models = vec![json!({
        "model_key": "m",
        "thinking_efforts": [{"id": "low"}, {"id": "high", "is_default": true}, "max"]
    })];
    assert_eq!(default_effort(&models, "m").as_deref(), Some("high"));
    assert_eq!(
        offered_efforts(&models, "m"),
        Some(efforts(&["low", "high", "max"]))
    );
    assert_eq!(offered_efforts(&models, "other"), None);
    assert_eq!(offered_efforts(&[json!({"model_key": "m"})], "m"), None);
}

#[test]
fn catalog_items_follow_catalog_order_and_cover_every_key() {
    let keys = efforts(&["m-b", "m-a", "m-old"]);
    let models = vec![
        json!({"model_key": "m-a"}),
        json!({"model_key": "m-hidden"}),
        json!({"model_key": "m-b"}),
        json!({"model_key": "m-a"}),
    ];
    let items = catalog_items(&keys, &models);
    let order: Vec<&str> = items.iter().map(|i| i["key"].as_str().unwrap()).collect();
    assert_eq!(order, vec!["m-a", "m-b", "m-old"]);
    // 旧 sidecar：没有目录，按清单逐个补。
    assert_eq!(catalog_items(&keys, &[]).len(), 3);
    assert!(catalog_items(&[], &models).is_empty());
}

#[test]
fn check_effort_validates_against_offered_list() {
    let offered = efforts(&["low", "high"]);
    let none: Vec<String> = Vec::new();
    assert_eq!(
        check_effort(Some(offered.as_slice()), " high ").unwrap(),
        "high"
    );
    let err = check_effort(Some(offered.as_slice()), "max").unwrap_err();
    assert_eq!(err.code, codes::BAD_REQUEST);
    assert!(check_effort(Some(none.as_slice()), "low").is_err());
    assert!(check_effort(None, "anything").is_ok());
    assert!(check_effort(None, "  ").is_err());
    assert!(check_effort(None, &"x".repeat(MAX_EFFORT_LEN + 1)).is_err());
}

#[test]
fn turn_effort_prefers_remembered_when_offered() {
    let offered = efforts(&["low", "medium", "high"]);
    let none: Vec<String> = Vec::new();
    let pick =
        |remembered| resolve_turn_effort(Some(offered.as_slice()), Some("medium"), remembered);
    assert_eq!(pick(Some("high")).as_deref(), Some("high"));
    assert_eq!(pick(Some("max")).as_deref(), Some("medium"));
    assert_eq!(pick(None).as_deref(), Some("medium"));
    assert_eq!(
        resolve_turn_effort(Some(none.as_slice()), Some("medium"), Some("low")),
        None
    );
    assert_eq!(
        resolve_turn_effort(None, Some("medium"), Some("max")).as_deref(),
        Some("max")
    );
    assert_eq!(resolve_turn_effort(None, None, None), None);
}

#[test]
fn model_check_is_lenient_only_without_a_list() {
    let keys = efforts(&["m-a"]);
    assert_eq!(check_model_in(&keys, "m-a").unwrap(), "m-a");
    assert_eq!(
        check_model_in(&keys, "m-z").unwrap_err().code,
        codes::NO_MODEL
    );
    assert!(check_model_in(&[], "m-z").is_ok());
}
