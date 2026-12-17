use super::*;
use serde_json::json;

fn base() -> Value {
    json!({
        "format": "stabledge-theme",
        "schemaVersion": 1,
        "name": { "zh-CN": "海风", "en": "Sea" },
        "version": "1.0.0",
        "minAppVersion": "0.4.6"
    })
}

fn bytes(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap()
}

fn field_errors(value: Value, app_version: &str) -> Vec<String> {
    let manifest = parse_manifest(&bytes(&value)).unwrap();
    let mut errors = Vec::new();
    check_fields(&manifest, app_version, &mut errors);
    errors.into_iter().map(|issue| issue.code).collect()
}

#[test]
fn a_minimal_manifest_parses_and_passes() {
    assert!(field_errors(base(), "0.4.6").is_empty());
    assert!(field_errors(base(), "0.4.6.1").is_empty());
}

#[test]
fn format_schema_and_unknown_fields_are_checked_first() {
    let mut wrong_format = base();
    wrong_format["format"] = json!("other");
    assert_eq!(
        parse_manifest(&bytes(&wrong_format)).unwrap_err().code,
        codes::MANIFEST_INVALID
    );

    let mut too_new = base();
    too_new["schemaVersion"] = json!(THEME_SCHEMA_VERSION + 1);
    too_new["futureField"] = json!(true);
    assert_eq!(
        parse_manifest(&bytes(&too_new)).unwrap_err().code,
        codes::SCHEMA_TOO_NEW
    );

    let mut unknown = base();
    unknown["css"] = json!("body{}");
    assert_eq!(
        parse_manifest(&bytes(&unknown)).unwrap_err().code,
        codes::MANIFEST_INVALID
    );

    assert_eq!(
        parse_manifest(b"not json").unwrap_err().code,
        codes::MANIFEST_INVALID
    );
}

#[test]
fn external_links_anywhere_are_rejected() {
    for (key, value) in [
        ("description", json!({ "en": "see https://example.com" })),
        ("preview", json!("data:image/png;base64,AAAA")),
        ("icon", json!("//cdn/icon.png")),
    ] {
        let mut manifest = base();
        manifest[key] = value;
        assert_eq!(
            parse_manifest(&bytes(&manifest)).unwrap_err().code,
            codes::EXTERNAL_LINK,
            "{key}"
        );
    }
    let mut in_key = base();
    in_key["tokens"] = json!({ "light": { "javascript:x": "#fff" } });
    assert_eq!(
        parse_manifest(&bytes(&in_key)).unwrap_err().code,
        codes::EXTERNAL_LINK
    );
}

#[test]
fn text_fields_are_bounded_and_plain() {
    let mut long = base();
    long["author"] = json!("a".repeat(MAX_TEXT_CHARS + 1));
    assert_eq!(field_errors(long, "0.4.6"), vec![codes::TEXT_INVALID]);

    let mut control = base();
    control["name"] = json!({ "en": "Sea\u{7}" });
    assert_eq!(field_errors(control, "0.4.6"), vec![codes::TEXT_INVALID]);

    let mut empty = base();
    empty["name"] = json!({ "en": "  " });
    assert_eq!(field_errors(empty, "0.4.6"), vec![codes::TEXT_INVALID]);

    let mut bad_locale = base();
    bad_locale["name"] = json!({ "en us": "Sea" });
    assert_eq!(field_errors(bad_locale, "0.4.6"), vec![codes::TEXT_INVALID]);
}

#[test]
fn min_app_version_is_compared_numerically() {
    let mut needs_newer = base();
    needs_newer["minAppVersion"] = json!("0.4.10");
    assert_eq!(field_errors(needs_newer, "0.4.6"), vec![codes::APP_TOO_OLD]);
    let mut garbage = base();
    garbage["minAppVersion"] = json!("latest");
    assert_eq!(
        field_errors(garbage, "0.4.6"),
        vec![codes::MANIFEST_INVALID]
    );
}

const CONV: &str = "conversation";

/// 主题把 `region` 的面纱写成 0；底板颜色写空串表示这一套没写。
fn veil_errors(light_bg: &str, dark_bg: &str, region: &str) -> Vec<String> {
    let mode = |bg: &str| match bg {
        "" => json!({}),
        value => json!({ "--assistant-message-bg": value }),
    };
    let mut manifest = base();
    manifest["tokens"] = json!({ "light": mode(light_bg), "dark": mode(dark_bg) });
    manifest["regions"][region] = json!({ "image": "assets/images/a.jpg", "veil": 0.0 });
    field_errors(manifest, "0.4.6")
}

#[test]
fn assistant_panel_relaxes_only_the_conversation_veil_floor() {
    let cases = [
        // 有底板：明暗两套都是看得见的直写颜色。
        ("#fff", "rgba(28, 28, 28, 0.9)", CONV, true),
        ("hsl(0, 0%, 100%)", "#1c1c1cff", CONV, true),
        ("#fff", "#000", "file", false),
        // 没底板：没写、只写一套、引用（不展开）。
        ("", "", CONV, false),
        ("#fff", "", CONV, false),
        ("var(--surface)", "#000", CONV, false),
    ];
    for (light, dark, region, accepted) in cases {
        assert_eq!(
            veil_errors(light, dark, region).is_empty(),
            accepted,
            "{light} {dark} {region}"
        );
    }
    // 底板透明或不透明度为 0。
    for clear in [
        "transparent",
        "rgba(255, 255, 255, 0)",
        "hsla(0, 0%, 0%, 0)",
        "#ffffff00",
    ] {
        assert!(!veil_errors(clear, clear, CONV).is_empty(), "{clear}");
    }
}

#[test]
fn regions_typography_and_login_ranges_are_checked() {
    let mut region = base();
    region["regions"] = json!({
        "conversation": { "image": "assets/images/a.jpg", "veil": 0.5 },
        "plugin": { "image": "assets/images/b.jpg" }
    });
    assert_eq!(
        field_errors(region, "0.4.6"),
        vec![codes::MANIFEST_INVALID; 2]
    );

    let mut typography = base();
    typography["typography"] = json!({ "offset": { "body": 5, "huge": 1 } });
    assert_eq!(
        field_errors(typography, "0.4.6"),
        vec![codes::MANIFEST_INVALID; 2]
    );

    let mut login = base();
    login["login"] = json!({ "background": { "veil": 0.1 } });
    assert_eq!(field_errors(login, "0.4.6"), vec![codes::MANIFEST_INVALID]);

    let mut splash = base();
    splash["splash"] = json!({ "background": { "light": "var(--surface)", "dark": "#000" } });
    assert_eq!(
        field_errors(splash, "0.4.6"),
        vec![codes::TOKEN_VALUE_INVALID]
    );

    let mut icons = base();
    icons["icons"] = json!({ "byName": { "bad key": "assets/icons/a.svg" } });
    assert_eq!(field_errors(icons, "0.4.6"), vec![codes::MANIFEST_INVALID]);
}
