use super::*;
use crate::tui_bridge::protocol::reply_line;
use crate::tui_bridge::protocol_settings_write::codes;

fn wire(error: BridgeError) -> Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<Value>(&line).unwrap_or_default()["error"].clone()
}

#[test]
fn shape_lists_the_engines_in_order() {
    let shaped = shape(&WebResearchPrefs::default());
    assert_eq!(shaped["enabled"], json!(true));
    assert_eq!(shaped["engine"], json!("baidu_html"));
    assert_eq!(shaped["engines"], json!(["baidu_html", "google_html"]));
}

#[test]
fn errors_map_to_section_90() {
    let body = wire(from_error(WebResearchError::Invalid {
        field: "engine",
        detail: "unsupported search engine",
    }));
    assert_eq!(body["code"], codes::SETTINGS_INVALID);
    assert_eq!(body["field"], "engine");
    let body = wire(from_error(WebResearchError::Storage("disk".to_owned())));
    assert_eq!(body["code"], codes::SETTINGS_WRITE_FAILED);
}
