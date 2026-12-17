//! `config_proxy` 的单测：路由白名单、Key 引用段与回包解析。

use super::*;

#[test]
fn allows_only_listed_routes() {
    for (method, path) in [
        ("GET", "/v1/config/document"),
        ("PUT", "/v1/config/document"),
        ("DELETE", "/v1/usage/records"),
        ("PATCH", "/v1/config/models/deepseek-chat"),
        ("POST", "/v1/config/plugins/com.example.tool/trust"),
        ("POST", "/v1/config/providers/ollama-local/models:bulk"),
        ("POST", "/v1/config/model-discovery"),
        ("GET", "/v1/config/effective/models/deepseek-chat"),
    ] {
        assert_eq!(check(method, path), Ok(()), "{method} {path}");
    }
    // 加了单模型生效视图（Q-554b）。
    assert_eq!(ALLOWED.len(), 39);
    for (method, path) in [
        ("GET", "/v1/config/model-discovery"),
        ("POST", "/v1/config/providers/ollama-local/models:delete"),
        ("PUT", "/v1/config/credentials"),
        ("DELETE", "/v1/config/credentials"),
        ("POST", "/v1/lite/shutdown"),
        ("PUT", "/v1/config/providers/openai"),
        ("PATCH", "/v1/config/providers"),
        ("POST", "/v1/messages"),
        ("get", "/v1/config/document"),
        ("DELETE", "/v1/config/document"),
        ("GET", "/v1/config/document/"),
        ("GET", "/v1/config/document?x=1"),
        ("GET", "/v1/config/../lite/shutdown"),
        // 来源地址信任改由宿主命令 `me_key_origins_*` 管，组件不再有这几条。
        (
            "GET",
            "/v1/config/credentials/keychain%3Aopenai%2F1/origins",
        ),
        (
            "POST",
            "/v1/config/credentials/keychain%3Aopenai%2F1/origins",
        ),
        (
            "DELETE",
            "/v1/config/credentials/keychain%3Aopenai%2F1/origins",
        ),
    ] {
        assert!(check(method, path).is_err(), "{method} {path}");
    }
}

#[test]
fn path_parameters_are_single_safe_segments() {
    for path in [
        "/v1/config/plugins//trust",
        "/v1/config/plugins/a/b/trust",
        "/v1/config/plugins/../trust",
        "/v1/config/plugins/%2E%2E/trust",
        "/v1/config/plugins/a%5Cb/trust",
        "/v1/config/plugins/a%00b/trust",
        "/v1/config/plugins/a:b/trust",
    ] {
        assert!(check("POST", path).is_err(), "{path}");
    }
}

#[test]
fn key_routes_require_an_encoded_key_ref() {
    assert_eq!(
        check(
            "PATCH",
            "/v1/config/providers/openai/keys/keychain%3Aopenai%2F1"
        ),
        Ok(())
    );
    assert!(check("DELETE", "/v1/config/providers/openai/keys/primary").is_err());
    // 宿主只收 encodeURIComponent 编码后的段（冒号、斜杠都编码）。
    assert!(check(
        "GET",
        "/v1/config/providers/openai/keys/keychain:openai%2F1"
    )
    .is_err());
    assert_eq!(
        check(
            "POST",
            "/v1/config/providers/openai/keys/keychain%3Aopenai%2F1/test"
        ),
        Ok(())
    );
    assert!(check("POST", "/v1/config/providers/openai/keys/primary/test").is_err());
    assert!(check(
        "GET",
        "/v1/config/providers/openai/keys/keychain%3Aopenai%2F1/test"
    )
    .is_err());
}

#[test]
fn reply_keeps_business_status_and_rejects_malformed_replies() {
    let reply = parse_reply(json!({"status": 422, "body": {"error_code": "X"}})).unwrap();
    assert_eq!(reply.status, 422);
    assert_eq!(reply.body, json!({"error_code": "X"}));
    let empty = parse_reply(json!({"status": 204})).unwrap();
    assert_eq!(empty.body, Value::Null);
    for bad in [json!(null), json!({"status": "200"}), json!({"status": 42})] {
        assert_eq!(parse_reply(bad).unwrap_err().code, ERR_BAD_REPLY);
    }
}

#[tokio::test]
async fn forward_checks_the_route_before_using_the_channel() {
    use super::super::channel::testing::{ScriptedChannel, SERIAL};
    let _serial = SERIAL.lock().await;
    let scripted = std::sync::Arc::new(ScriptedChannel::new().on(METHOD_CONFIG_REQUEST, |_| {
        Ok(json!({"status": 200, "body": {"items": []}}))
    }));
    channel::install(scripted.clone());
    let denied = MeCoreConfigRequest {
        method: "POST".into(),
        path: "/v1/lite/shutdown".into(),
        query: None,
        body: None,
    };
    assert_eq!(
        forward(&denied, "en").await.unwrap_err().code,
        ERR_ROUTE_NOT_ALLOWED
    );
    let allowed = MeCoreConfigRequest {
        method: "GET".into(),
        path: "/v1/config/providers".into(),
        query: None,
        body: None,
    };
    let reply = forward(&allowed, "zh-CN").await.unwrap();
    assert_eq!(reply.status, 200);
    let calls = scripted.calls.lock().unwrap().clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].1["path"], "/v1/config/providers");
    assert_eq!(calls[0].1["locale"], "zh-CN");
    channel::clear();
}
