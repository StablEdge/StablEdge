//! `worker.progress` 帧校验的纯判定单测：字段白名单、取值范围与登记册上限。
//! 路由、限频与投递的用例在上级的 `progress_tests.rs`；`params` 与 `JSONRPC_ID` 两边共用，
//! 只在那边定义一份。

use serde_json::json;

use crate::plugin_worker::progress::tests::{params, JSONRPC_ID};

use super::*;

fn limits() -> ProgressLimits {
    super::limits().copied().expect("registry limits")
}

#[test]
fn limits_come_from_the_generated_registry() {
    // 登记册里 maxPayloadBytes = 65536、message.maxLength = 1024；改登记册会同时改这里。
    let parsed: Value = serde_json::from_str(REGISTRY_JSON).expect("registry json");
    let entry = parsed["notifications"]
        .as_array()
        .expect("notifications")
        .iter()
        .find(|item| item["name"] == WORKER_PROGRESS)
        .expect("worker.progress entry");
    assert_eq!(
        limits(),
        ProgressLimits {
            frame_bytes: entry["maxPayloadBytes"].as_u64().unwrap() as usize,
            message_chars: 1024,
        }
    );
}

#[test]
fn valid_params_parse() {
    let parsed = parse_params(Some(&params(json!(JSONRPC_ID))), JSONRPC_ID, &limits()).unwrap();
    assert_eq!(parsed.progress, 0.4);
    assert_eq!(parsed.message.as_deref(), Some("half"));
    // message 可缺省；progress 取边界值也合法。
    let bare = json!({ "request_id": JSONRPC_ID, "progress": 1 });
    let parsed = parse_params(Some(&bare), JSONRPC_ID, &limits()).unwrap();
    assert_eq!(parsed.progress, 1.0);
    assert_eq!(parsed.message, None);
    let zero = json!({ "request_id": JSONRPC_ID, "progress": 0 });
    assert!(parse_params(Some(&zero), JSONRPC_ID, &limits()).is_ok());
}

#[test]
fn mismatched_and_integer_request_ids_are_dropped() {
    for id in [json!("other"), json!(7), json!(null)] {
        assert_eq!(
            parse_params(Some(&params(id)), JSONRPC_ID, &limits()),
            Err(DropReason::RequestMismatch)
        );
    }
}

#[test]
fn out_of_range_or_non_numeric_progress_is_dropped() {
    for progress in [
        json!(-0.1),
        json!(1.5),
        json!("0.4"),
        json!(null),
        json!(true),
    ] {
        let value = json!({ "request_id": JSONRPC_ID, "progress": progress });
        assert_eq!(
            parse_params(Some(&value), JSONRPC_ID, &limits()),
            Err(DropReason::ProgressInvalid)
        );
    }
    // JSON 表达不了 NaN / 无穷大；指数溢出的字面量在 rpc 层解析整帧时就失败，
    // 到不了 parse_params，is_finite 只是防御。
    let missing = json!({ "request_id": JSONRPC_ID });
    assert_eq!(
        parse_params(Some(&missing), JSONRPC_ID, &limits()),
        Err(DropReason::ProgressInvalid)
    );
}

#[test]
fn overlong_or_non_string_message_is_dropped() {
    let long = "x".repeat(limits().message_chars + 1);
    let value = json!({ "request_id": JSONRPC_ID, "progress": 0.5, "message": long });
    assert_eq!(
        parse_params(Some(&value), JSONRPC_ID, &limits()),
        Err(DropReason::MessageInvalid)
    );
    // 边界：正好 1024 个字符（多字节字符按字符数而不是字节数算）。
    let full = "字".repeat(limits().message_chars);
    let value = json!({ "request_id": JSONRPC_ID, "progress": 0.5, "message": full });
    assert!(parse_params(Some(&value), JSONRPC_ID, &limits()).is_ok());
    let value = json!({ "request_id": JSONRPC_ID, "progress": 0.5, "message": null });
    assert_eq!(
        parse_params(Some(&value), JSONRPC_ID, &limits()),
        Err(DropReason::MessageInvalid)
    );
}

#[test]
fn extra_fields_and_non_object_params_are_dropped() {
    let value = json!({ "request_id": JSONRPC_ID, "progress": 0.5, "extra": 1 });
    assert_eq!(
        parse_params(Some(&value), JSONRPC_ID, &limits()),
        Err(DropReason::ExtraField)
    );
    for value in [Value::Null, json!([]), json!("x")] {
        assert_eq!(
            parse_params(Some(&value), JSONRPC_ID, &limits()),
            Err(DropReason::ParamsNotObject)
        );
    }
    assert_eq!(
        parse_params(None, JSONRPC_ID, &limits()),
        Err(DropReason::ParamsNotObject)
    );
}
