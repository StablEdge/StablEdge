use serde_json::json;

use super::*;

fn inputs(value: Value) -> Outputs {
    let Value::Object(map) = value else {
        panic!("inputs must be an object");
    };
    map
}

fn config(value: Value) -> LlmNodeConfig {
    serde_json::from_value(value).expect("config parses")
}

#[test]
fn user_text_joins_context_data_and_prompt() {
    let text = user_text(&inputs(json!({"context": "ctx", "data": {"a": 1}})), "ask");
    assert_eq!(text, "ctx\n\n{\n  \"a\": 1\n}\n\nask");
    assert_eq!(
        user_text(&inputs(json!({"context": "", "data": 0})), "p"),
        "p"
    );
    assert_eq!(user_text(&inputs(json!({"data": "d"})), ""), "d");
}

#[test]
fn messages_carry_system_and_image_parts() {
    let plain = messages("", "hi", None);
    assert_eq!(plain, json!([{"role": "user", "content": "hi"}]));
    let with_image = messages("sys", " ", Some("https://x/y.png"));
    assert_eq!(
        with_image,
        json!([
            {"role": "system", "content": "sys"},
            {"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": "https://x/y.png", "detail": "auto"}},
            ]},
        ])
    );
}

#[test]
fn params_follow_the_thinking_switch() {
    let off = config(
        json!({"model": "m", "prompt": "p", "thinking": "off", "reasoningEffort": "high", "temperature": 0.5}),
    );
    assert_eq!(
        request_params(&off),
        json!({"temperature": 0.5, "thinking": "disabled"})
    );
    let on = config(json!({"model": "m", "prompt": "p", "reasoningEffort": " low "}));
    assert_eq!(
        request_params(&on),
        json!({"thinking": "enabled", "reasoning_effort": "low"})
    );
    let silent = config(json!({"model": "m", "prompt": "p"}));
    assert_eq!(request_params(&silent), json!({}));
}

#[test]
fn mime_follows_the_extension() {
    assert_eq!(mime_of("a/b.PNG"), "image/png");
    assert_eq!(mime_of("c.jpeg"), "image/jpeg");
    assert_eq!(mime_of("d.unknown"), "application/octet-stream");
}

#[tokio::test]
async fn linked_images_pass_through_and_blank_is_none() {
    let flow = FlowOutputs::new();
    let linked = image_url(
        &inputs(json!({"image": " data:image/png;base64,AA "})),
        &flow,
    )
    .await
    .expect("resolves");
    assert_eq!(linked.as_deref(), Some("data:image/png;base64,AA"));
    let none = image_url(&inputs(json!({"image": "  "})), &flow)
        .await
        .expect("resolves");
    assert_eq!(none, None);
    let missing = image_url(&inputs(json!({})), &flow)
        .await
        .expect("resolves");
    assert_eq!(missing, None);
}
