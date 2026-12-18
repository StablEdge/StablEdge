use std::sync::Arc;

use serde_json::json;

use super::super::channel::testing::{ScriptedChannel, SERIAL};
use super::*;

fn temp_store() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(dir.path());
    (dir, path)
}

fn origins(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[test]
fn origins_are_normalized_and_only_http_s() {
    assert_eq!(
        normalize_origin("https://API.Example.com/v1/chat?x=1").as_deref(),
        Some("https://api.example.com")
    );
    assert_eq!(
        normalize_origin(" http://127.0.0.1:11434/ ").as_deref(),
        Some("http://127.0.0.1:11434")
    );
    assert_eq!(
        normalize_origin("https://a.example:443").as_deref(),
        Some("https://a.example")
    );
    for bad in [
        "ftp://a.example",
        "https://user:pw@a.example",
        "not a url",
        "file:///c:/x",
        "",
    ] {
        assert_eq!(normalize_origin(bad), None, "{bad}");
    }
}

#[test]
fn trust_untrust_and_forget_round_trip() {
    let (_dir, path) = temp_store();
    assert!(list(&path).unwrap().is_empty());
    let key = "keychain:openai/1";
    assert_eq!(
        trust(
            &path,
            key,
            &origins(&["https://a.example/v1", "http://10.0.0.2:8000"])
        )
        .unwrap(),
        origins(&["http://10.0.0.2:8000", "https://a.example"])
    );
    // 幂等。
    trust(&path, key, &origins(&["https://a.example"])).unwrap();
    let listed = list(&path).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].key_ref, key);
    assert_eq!(listed[0].origins.len(), 2);

    assert_eq!(
        untrust(&path, key, &origins(&["http://10.0.0.2:8000"])).unwrap(),
        origins(&["https://a.example"])
    );
    assert!(untrust(&path, key, &origins(&["https://a.example"]))
        .unwrap()
        .is_empty());
    assert!(list(&path).unwrap().is_empty());

    trust(&path, key, &origins(&["https://a.example"])).unwrap();
    forget_key(&path, key).unwrap();
    assert!(list(&path).unwrap().is_empty());
}

#[test]
fn bad_input_is_rejected_without_touching_the_file() {
    let (_dir, path) = temp_store();
    for (key, values) in [
        ("openai", origins(&["https://a.example"])),
        ("keychain:openai/1", Vec::new()),
        ("keychain:openai/1", origins(&["ftp://a.example"])),
        (
            "keychain:openai/1",
            vec!["https://a.example".to_string(); 21],
        ),
    ] {
        let error = trust(&path, key, &values).unwrap_err();
        assert_eq!(error.code, ERR_INVALID, "{key} {values:?}");
    }
    assert!(!path.exists());
}

#[test]
fn a_corrupt_file_is_not_overwritten() {
    let (_dir, path) = temp_store();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "{not json").unwrap();
    let error = trust(&path, "keychain:a/1", &origins(&["https://a.example"])).unwrap_err();
    assert_eq!(error.code, ERR_STORE);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "{not json");
    std::fs::write(&path, r#"{"version":99}"#).unwrap();
    assert_eq!(list(&path).unwrap_err().code, ERR_STORE);
}

fn local_origins(path: &Path) -> Vec<String> {
    load(path).unwrap().local.into_iter().collect()
}

#[test]
fn saving_a_provider_registers_its_base_url_as_a_local_origin() {
    let (_dir, path) = temp_store();
    let body = json!({"id": "ollama", "config": {"base_url": "http://127.0.0.1:11434/v1"}});
    // 失败的保存、别的路由、没有 base_url 都不登记。
    after_config_write(&path, "POST", "/v1/config/providers", Some(&body), 422);
    after_config_write(&path, "POST", "/v1/config/models", Some(&body), 201);
    after_config_write(
        &path,
        "PATCH",
        "/v1/config/providers/a/keys/b",
        Some(&body),
        200,
    );
    after_config_write(
        &path,
        "POST",
        "/v1/config/providers",
        Some(&json!({"config": {}})),
        201,
    );
    assert!(local_origins(&path).is_empty());

    after_config_write(&path, "POST", "/v1/config/providers", Some(&body), 201);
    let patch = json!({"config": {"base_url": "http://192.168.1.9:8000"}, "revision": "r"});
    after_config_write(
        &path,
        "PATCH",
        "/v1/config/providers/vllm",
        Some(&patch),
        200,
    );
    assert_eq!(
        local_origins(&path),
        origins(&["http://127.0.0.1:11434", "http://192.168.1.9:8000"])
    );
}

#[test]
fn connecting_a_draft_registers_its_base_url_before_forwarding() {
    let (_dir, path) = temp_store();
    const DISCOVERY: &str = "/v1/config/model-discovery";
    let draft = json!({"preset_id": "localai", "base_url": "http://192.168.1.9:8080/v1"});
    // 别的方法、别的路由、存好的服务商（不带 base_url）、坏地址都不登记。
    before_config_request(&path, "GET", DISCOVERY, Some(&draft));
    before_config_request(&path, "POST", "/v1/config/providers", Some(&draft));
    before_config_request(&path, "POST", DISCOVERY, Some(&json!({"provider_id": "a"})));
    before_config_request(
        &path,
        "POST",
        DISCOVERY,
        Some(&json!({"preset_id": "x", "base_url": "ftp://a.example"})),
    );
    before_config_request(&path, "POST", DISCOVERY, None);
    assert!(local_origins(&path).is_empty());

    before_config_request(&path, "POST", DISCOVERY, Some(&draft));
    assert_eq!(local_origins(&path), origins(&["http://192.168.1.9:8080"]));
}

#[test]
fn picks_the_named_provider_origin() {
    let status = json!({"providers": [
        {"id": "a", "effective_origin": "https://a.example"},
        {"id": "b", "effective_origin": null},
        {"id": "c", "effective_origin": "  "}
    ]});
    assert_eq!(
        effective_origin(status.clone(), "a").as_deref(),
        Some("https://a.example")
    );
    assert_eq!(effective_origin(status.clone(), "b"), None);
    assert_eq!(effective_origin(status.clone(), "c"), None);
    assert_eq!(effective_origin(status, "missing"), None);
    assert_eq!(effective_origin(json!("not an object"), "a"), None);
}

#[tokio::test]
async fn saving_a_key_trusts_the_effective_origin_reported_by_the_component() {
    let _serial = SERIAL.lock().await;
    let (_dir, path) = temp_store();
    channel::clear();
    assert_eq!(
        trust_effective_origin(&path, "a", "keychain:a/1").await,
        Ok(false)
    );

    channel::install(Arc::new(ScriptedChannel::new().on(
        METHOD_CONFIG_REQUEST,
        |params| {
            assert_eq!(params["path"], ROUTE_CONFIG_STATUS);
            Ok(json!({"status": 200, "body": {"providers": [
                {"id": "a", "effective_origin": "https://a.example"}
            ]}}))
        },
    )));
    assert_eq!(
        trust_effective_origin(&path, "a", "keychain:a/1").await,
        Ok(true)
    );
    assert_eq!(
        trust_effective_origin(&path, "missing", "keychain:missing/1").await,
        Ok(false)
    );
    channel::clear();
    let listed = list(&path).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].origins, origins(&["https://a.example"]));
}
