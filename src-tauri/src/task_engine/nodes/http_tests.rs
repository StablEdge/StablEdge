use serde_json::json;

use super::*;

fn config(value: Value) -> HttpRequestNodeConfig {
    serde_json::from_value(value).expect("config parses")
}

#[test]
fn json_and_form_bodies_get_a_default_content_type() {
    let flow = FlowOutputs::new();
    let json_req = request(
        &config(
            json!({"method": "POST", "url": "https://x.test", "bodyType": "json", "body": "{}"}),
        ),
        &flow,
    )
    .expect("request builds");
    assert_eq!(json_req.method, "POST");
    assert_eq!(
        json_req
            .headers
            .get(HEADER_CONTENT_TYPE)
            .map(String::as_str),
        Some(CONTENT_TYPE_JSON)
    );
    assert_eq!(json_req.body, "{}");
    let form_req = request(
        &config(json!({"method": "PUT", "url": "https://x.test", "bodyType": "form"})),
        &flow,
    )
    .expect("request builds");
    assert_eq!(
        form_req
            .headers
            .get(HEADER_CONTENT_TYPE)
            .map(String::as_str),
        Some(CONTENT_TYPE_FORM)
    );
}

#[test]
fn explicit_content_type_wins_and_none_drops_the_body() {
    let flow = FlowOutputs::new();
    let req = request(
        &config(json!({
            "method": "GET",
            "url": "https://x.test",
            "headers": {"Content-Type": "text/plain"},
            "bodyType": "json",
            "body": "ignored?",
        })),
        &flow,
    )
    .expect("request builds");
    assert_eq!(req.headers.len(), 1);
    let none = request(
        &config(json!({"method": "GET", "url": "https://x.test", "bodyType": "none", "body": "b"})),
        &flow,
    )
    .expect("request builds");
    assert!(none.body.is_empty());
    assert!(none.headers.is_empty());
}

#[test]
fn templates_resolve_against_upstream_outputs() {
    let mut flow = FlowOutputs::new();
    let mut upstream = Outputs::new();
    upstream.insert("text".into(), json!("abc"));
    flow.insert("t".into(), upstream);
    let req = request(
        &config(json!({
            "method": "DELETE",
            "url": "https://x.test/{{t.text}}",
            "headers": {"x-key": "{{t.text}}"},
            "bodyType": "raw",
            "body": "v={{t.text}}",
        })),
        &flow,
    )
    .expect("request builds");
    assert_eq!(req.url, "https://x.test/abc");
    assert_eq!(req.headers.get("x-key").map(String::as_str), Some("abc"));
    assert_eq!(req.body, "v=abc");
}

#[test]
fn response_maps_to_gui_ports() {
    let out = response_outputs(FlowHttpResponse {
        status: 404,
        headers: HashMap::from([("a".to_string(), "b".to_string())]),
        body: "nope".into(),
        truncated: true,
    });
    assert_eq!(out.get(node_ports::STATUS_CODE), Some(&json!(404)));
    assert_eq!(out.get(node_ports::HEADERS), Some(&json!({"a": "b"})));
    assert_eq!(out.get(node_ports::BODY), Some(&json!("nope")));
    assert_eq!(out.get(node_ports::TRUNCATED), Some(&json!(true)));
}
