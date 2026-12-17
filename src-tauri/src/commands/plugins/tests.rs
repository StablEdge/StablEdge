//! `commands::plugins` 错误码映射测试（从 `mod.rs` 原样移出）。

use super::*;
use crate::plugin::codes;

#[test]
fn manifest_errors_keep_actionable_codes() {
    let cases = [
        (
            ManifestError::InvalidField("version"),
            codes::PLUGIN_MANIFEST_INVALID,
        ),
        (
            ManifestError::HashMismatch("payload/main.js".to_owned()),
            codes::PLUGIN_FILE_HASH_MISMATCH,
        ),
        (
            ManifestError::AppVersionUnsupported("9.0.0".to_owned()),
            codes::PLUGIN_APP_VERSION_UNSUPPORTED,
        ),
        (
            ManifestError::ChatChipResourceInvalid("c: payload/x".to_owned()),
            codes::PLUGIN_CHAT_CHIP_RESOURCE_INVALID,
        ),
        (
            ManifestError::ChatChipTooLarge("c: payload/x".to_owned()),
            codes::PLUGIN_CHAT_CHIP_TOO_LARGE,
        ),
    ];

    for (error, expected) in cases {
        let mapped = map_manifest_error(error);
        assert_eq!(mapped.code, expected);
        assert!(!mapped.retryable);
    }
}

#[test]
fn install_errors_keep_actionable_codes() {
    let cases = [
        (
            InstallError::InvalidPackage,
            codes::PLUGIN_PACKAGE_UNREADABLE,
        ),
        (
            InstallError::InvalidManifest,
            codes::PLUGIN_MANIFEST_INVALID,
        ),
        (
            InstallError::PackageTooLarge,
            codes::PLUGIN_PACKAGE_TOO_LARGE,
        ),
        (
            InstallError::PublisherChanged,
            codes::PLUGIN_PUBLISHER_CHANGED,
        ),
    ];

    for (error, expected) in cases {
        let mapped = map_install_error(error);
        assert_eq!(mapped.code, expected);
        assert!(!mapped.retryable);
    }
}

#[test]
fn busy_registry_install_keeps_code_and_logs_redacted_sqlite_fields() {
    use crate::plugin::registry_log::registry_error_fields;
    use rusqlite::ffi;
    let busy = || {
        rusqlite::Error::SqliteFailure(
            ffi::Error::new(ffi::SQLITE_BUSY),
            Some("database is locked at C:\\x\\user.db".to_owned()),
        )
    };

    let mapped = map_install_error(InstallError::Registry(busy()));
    assert_eq!(mapped.code, codes::PLUGIN_INSTALL_FAILED);
    assert!(!mapped.message.contains("C:\\"));

    let fields = registry_error_fields(&busy());
    assert_eq!(fields.sqlite_code, Some(ffi::SQLITE_BUSY));
    assert!(fields.busy);
    assert!(!fields.detail.contains("C:\\"));
    assert!(!fields.detail.contains("user.db"));
}
