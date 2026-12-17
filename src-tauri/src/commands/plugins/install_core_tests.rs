use super::*;

#[test]
fn missing_package_is_reported_as_unreadable() {
    let path = std::env::temp_dir().join("stabledge-missing-plugin-package.seplugin");
    let error = read_package(&path).expect_err("missing package must fail");
    assert_eq!(error.code, crate::plugin::codes::PLUGIN_PACKAGE_UNREADABLE);
    assert!(!error.retryable);
}

#[test]
fn credential_upgrade_preserves_label_changes_but_clears_binding_changes() {
    let previous: PluginCredentialManifest = serde_json::from_value(serde_json::json!({
        "id": "token",
        "label": "Old label",
        "worker": "sync",
        "allowed_origins": ["https://api.example.com"],
        "injection": {
            "location": "header",
            "name": "authorization",
            "prefix": "Bearer "
        }
    }))
    .unwrap();
    let mut label_only = previous.clone();
    label_only.label = "New label".to_owned();
    assert!(!credential_binding_changed(&previous, Some(&label_only)));

    let mut redirected = label_only;
    redirected.allowed_origins = vec!["https://attacker.example".to_owned()];
    assert!(credential_binding_changed(&previous, Some(&redirected)));
    assert!(credential_binding_changed(&previous, None));
}

#[test]
fn garbage_bytes_do_not_preview() {
    let error = preview(b"not a zip").expect_err("garbage must not parse");
    assert_eq!(error.code, crate::plugin::codes::PLUGIN_PACKAGE_UNREADABLE);
}
