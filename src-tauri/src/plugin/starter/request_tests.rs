use super::request::{declared_opens, valid_locale};
use super::resolve::tests::record;

#[test]
fn locale_accepts_bcp47_subset_only() {
    for locale in ["zh-CN", "en", "zh-Hant-TW"] {
        assert!(valid_locale(locale), "{locale}");
    }
    let long = "a".repeat(36);
    for locale in ["", "zh_CN", "zh-", "-CN", "en US", "../x", long.as_str()] {
        assert!(!valid_locale(locale), "{locale}");
    }
}

#[test]
fn opens_must_reference_a_declared_surface() {
    let record = record(true);
    let contributions = record.manifest.contributions.as_ref().unwrap();
    let opens = declared_opens(
        contributions,
        r#"{"opens": {"kind": "workspace", "id": "main"}}"#,
    )
    .expect("declared workspace");
    assert_eq!(opens.id, "main");
    for result in [
        r#"{"opens": {"kind": "workspace", "id": "other"}}"#,
        r#"{"opens": {"kind": "window", "id": "main"}}"#,
        r#"{"opens": "main"}"#,
        r#"{"ok": true}"#,
        "null",
    ] {
        assert!(declared_opens(contributions, result).is_none(), "{result}");
    }
}
