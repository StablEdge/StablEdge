//! `workers[].host_only_methods`：序列化 / 签名字节与 validate_v3 规则。
//! JS 侧同一断言见 `scripts/plugin-manifest-host-only.test.mjs`（两端 worker 规范化字节一致）。

use super::*;

/// 两端共同断言的 worker 规范化字节（JCS 排序后）。JS 测试里写同一常量。
const CANONICAL_WORKER_WITH_HOST_ONLY: &str = concat!(
    r#"{"activation":"on_demand","entrypoint":"payload/worker/main.py","#,
    r#""execution_policy":"sandbox","host_only_methods":["control.turn_end","control.resume"],"#,
    r#""id":"main","isolation":"sandboxed_plugin","protocol_version":"2.0","#,
    r#""resource_limits":{"cpu_percent":25,"max_inflight":8,"memory_mb":512}}"#
);

fn with_host_only(methods: serde_json::Value) -> serde_json::Value {
    let mut value = super::tests::v3_manifest();
    value["workers"][0]["host_only_methods"] = methods;
    value
}

fn parse(value: serde_json::Value) -> PluginManifest {
    serde_json::from_value(value).unwrap()
}

fn payload_text(manifest: &PluginManifest) -> String {
    String::from_utf8_lossy(&manifest.signing_payload().unwrap()).into_owned()
}

#[test]
fn empty_or_missing_host_only_methods_do_not_enter_signing_payload() {
    let missing = parse(super::tests::v3_manifest());
    let empty = parse(with_host_only(serde_json::json!([])));
    assert!(empty.workers[0].host_only_methods.is_empty());
    assert!(!payload_text(&missing).contains("host_only_methods"));
    assert_eq!(
        missing.signing_payload().unwrap(),
        empty.signing_payload().unwrap(),
        "空数组与缺省必须签名字节一致，现存插件签名不失效"
    );
}

#[test]
fn non_empty_host_only_methods_enter_signing_payload_in_js_canonical_form() {
    let manifest = parse(with_host_only(serde_json::json!([
        "control.turn_end",
        "control.resume"
    ])));
    assert!(manifest.validate().is_ok());
    let text = payload_text(&manifest);
    assert!(
        text.contains(CANONICAL_WORKER_WITH_HOST_ONLY),
        "worker 规范化字节与 JS 打包器不一致: {text}"
    );
    let missing = parse(super::tests::v3_manifest());
    assert_ne!(
        manifest.signing_payload().unwrap(),
        missing.signing_payload().unwrap()
    );
    assert!(manifest.workers[0].is_host_only_method("control.resume"));
    assert!(!manifest.workers[0].is_host_only_method("pc.click"));
}

#[test]
fn host_only_methods_reject_bad_names_duplicates_and_overflow() {
    let too_long = "a".repeat(129);
    let overflow: Vec<String> = (0..17).map(|index| format!("control.m{index}")).collect();
    for methods in [
        serde_json::json!([""]),
        serde_json::json!(["control turn"]),
        serde_json::json!(["control/turn"]),
        serde_json::json!(["控制"]),
        serde_json::json!([too_long]),
        serde_json::json!(["control.resume", "control.resume"]),
        serde_json::json!(overflow),
    ] {
        let manifest = parse(with_host_only(methods.clone()));
        assert!(
            matches!(
                manifest.validate(),
                Err(ManifestError::InvalidField("workers"))
            ),
            "{methods} 应被拒绝"
        );
    }
    let max_ok: Vec<String> = (0..16).map(|index| format!("control.m{index}")).collect();
    assert!(parse(with_host_only(serde_json::json!(max_ok)))
        .validate()
        .is_ok());
    assert!(parse(with_host_only(serde_json::json!(["a".repeat(128)])))
        .validate()
        .is_ok());
}

#[test]
fn trigger_operation_must_not_target_host_only_method() {
    let mut value = with_host_only(serde_json::json!(["control.turn_end"]));
    value["triggers"] = serde_json::json!([{
        "id": "tick",
        "kind": "startup",
        "worker": "main",
        "operation": "control.turn_end",
        "catch_up": "skip"
    }]);
    assert!(matches!(
        parse(value.clone()).validate(),
        Err(ManifestError::InvalidField("triggers"))
    ));
    value["triggers"][0]["operation"] = serde_json::json!("docs.sync");
    assert!(parse(value).validate().is_ok());
}

#[test]
fn event_channel_operation_must_not_target_host_only_method() {
    let mut value = with_host_only(serde_json::json!(["control.turn_end"]));
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "permission": "events.connect",
            "worker": "main",
            "optional": true
        }));
    value["event_channels"] = serde_json::json!([{
        "id": "updates",
        "kind": "sse",
        "worker": "main",
        "operation": "control.turn_end",
        "url": "https://events.example.com/stream"
    }]);
    assert!(matches!(
        parse(value.clone()).validate(),
        Err(ManifestError::InvalidField("event_channels"))
    ));
    value["event_channels"][0]["operation"] = serde_json::json!("events.consume");
    assert!(parse(value).validate().is_ok());
}
