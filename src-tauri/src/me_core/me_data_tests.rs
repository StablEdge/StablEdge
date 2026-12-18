use serde_json::json;

use super::*;

fn auth(styles: Value) -> String {
    json!({ "schema_version": 1, "styles": styles }).to_string()
}

fn preset(default_origins: Value, local_probes: Value) -> String {
    json!({ "schema_version": 1, "default_origins": default_origins, "local_probes": local_probes })
        .to_string()
}

fn good_preset() -> String {
    preset(
        json!(["http://127.0.0.1:11434", "https://api.example.com"]),
        json!([{ "origin": "http://127.0.0.1:11434", "path": "/api/version" }]),
    )
}

#[test]
fn parses_header_none_and_self_signed_styles() {
    let data = parse(
        &auth(json!({
            "bearer": { "placement": "header", "name": "Authorization", "prefix": "Bearer " },
            "none": null,
            "signed": { "self_signed": true },
        })),
        &good_preset(),
    )
    .unwrap();
    assert_eq!(
        data.auth_style("bearer"),
        Some(&AuthStyle::Header {
            name: HeaderName::from_static("authorization"),
            prefix: "Bearer ".into(),
        })
    );
    assert_eq!(data.auth_style("none"), Some(&AuthStyle::None));
    assert_eq!(data.auth_style("signed"), Some(&AuthStyle::SelfSigned));
    assert_eq!(data.auth_style("missing"), None);
    assert!(data.default_origins.contains("https://api.example.com"));
    // 只比 origin：探测路径之外的请求也算默认地址；端口或主机不同则不算。
    assert!(data.is_local_default("http://127.0.0.1:11434"));
    assert!(!data.is_local_default("http://127.0.0.1:11435"));
    assert!(!data.is_local_default("http://localhost:11434"));
}

#[test]
fn rejects_unsafe_auth_styles() {
    for style in [
        json!({ "placement": "header", "name": "Host", "prefix": "" }),
        json!({ "placement": "header", "name": "COOKIE", "prefix": "" }),
        json!({ "placement": "header", "name": "bad name", "prefix": "" }),
        json!({ "placement": "header", "name": "x-key", "prefix": "a\r\nb" }),
        json!({ "placement": "header", "name": "x-key" }),
        json!({ "placement": "query", "name": "key", "prefix": "" }),
        json!({ "self_signed": true, "extra": 1 }),
        json!("bearer"),
    ] {
        assert!(
            parse(&auth(json!({ "s": style })), &good_preset()).is_err(),
            "{style}"
        );
    }
}

#[test]
fn rejects_unnormalized_origins_bad_probes_and_unknown_versions() {
    let styles = auth(json!({}));
    for doc in [
        preset(json!(["https://api.example.com/"]), json!([])),
        preset(json!(["https://API.example.com"]), json!([])),
        preset(json!(["https://api.example.com:443"]), json!([])),
        preset(json!(["ftp://x"]), json!([])),
        preset(
            json!([]),
            json!([{ "origin": "http://127.0.0.1:80", "path": "/v1" }]),
        ),
        preset(
            json!([]),
            json!([{ "origin": "http://127.0.0.1:1234", "path": "v1" }]),
        ),
        preset(
            json!([]),
            json!([{ "origin": "http://127.0.0.1:1234", "path": "/v1?x=1" }]),
        ),
    ] {
        assert!(parse(&styles, &doc).is_err(), "{doc}");
    }
    let v2 = json!({ "schema_version": 2, "styles": {} }).to_string();
    assert!(parse(&v2, &good_preset()).is_err());
}

#[test]
fn loads_from_a_directory_and_reports_missing_files() {
    let dir = tempfile::tempdir().unwrap();
    assert!(load(dir.path()).unwrap_err().contains(AUTH_STYLES_FILE));
    std::fs::write(
        dir.path().join(AUTH_STYLES_FILE),
        auth(json!({ "none": null })),
    )
    .unwrap();
    std::fs::write(dir.path().join(PRESET_ORIGINS_FILE), good_preset()).unwrap();
    assert_eq!(load(dir.path()).unwrap().local_probes.len(), 1);
}

/// 源码树里拷入了 MH 的组件目录时，用真数据走一遍（不在就跳过）。
#[test]
fn bundled_component_data_passes_when_present() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("stabledge-mh")
        .join(DIR_NAME);
    if dir.is_dir() {
        let data = load(&dir).unwrap();
        assert!(matches!(
            data.auth_style("bearer"),
            Some(AuthStyle::Header { .. })
        ));
    }
}
