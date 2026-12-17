use serde_json::json;

use super::*;
use crate::crash::exit_record::{ExitReason, ExitRecord, ExitRecordKind};

fn panic_record(kind: ExitRecordKind) -> ExitRecord {
    let mut record = ExitRecord::new(
        kind,
        ExitReason::Panic,
        "2026-11-30T01:02:03.000Z".to_owned(),
        "session-1",
        "1.2.3",
    );
    record.location = Some("src/x.rs:1:2".to_owned());
    record.thread = Some("main".to_owned());
    record.payload = Some("boom".to_owned());
    record.detail = Some("window main".to_owned());
    record
}

#[test]
fn routes_only_its_prefixes() {
    assert!(handles(methods::DIAG_LAST_EXIT));
    assert!(handles(methods::DIAG_LOG_BUNDLE));
    assert!(handles(methods::SETTINGS_SAFETY));
    assert!(!handles("threads.list"));
    assert!(!handles("host.shutdown"));
}

#[test]
fn capabilities_match_method_names() {
    use super::super::protocol::settings::capabilities::STATIC;
    assert_eq!(
        STATIC,
        [
            methods::DIAG_LAST_EXIT,
            methods::DIAG_LOG_BUNDLE,
            methods::SETTINGS_SAFETY
        ]
    );
}

#[test]
fn offline_bundle_uses_the_same_dir_code() {
    assert_eq!(crate::diag::cli::DIAG_DIR_INVALID, codes::DIAG_DIR_INVALID);
}

#[test]
fn last_exit_drops_stack_location_thread_and_detail() {
    let status = LastExitStatus {
        previous: Some(panic_record(ExitRecordKind::SessionEnd)),
        abnormal: true,
        incidents: vec![panic_record(ExitRecordKind::Incident)],
    };
    let value = last_exit_json(&status);
    assert_eq!(
        value,
        json!({
            "previous": {
                "kind": "session_end",
                "reason": "panic",
                "at": "2026-11-30T01:02:03.000Z",
                "version": "1.2.3",
            },
            "abnormal": true,
            "incidents": [{"reason": "panic", "at": "2026-11-30T01:02:03.000Z"}],
        })
    );
    let text = value.to_string();
    for hidden in ["src/x.rs", "boom", "window main", "session-1"] {
        assert!(!text.contains(hidden), "{hidden} leaked");
    }
}

#[test]
fn first_run_has_no_previous() {
    let status = LastExitStatus {
        previous: None,
        abnormal: false,
        incidents: Vec::new(),
    };
    assert_eq!(
        last_exit_json(&status),
        json!({"previous": null, "abnormal": false, "incidents": []})
    );
}

#[test]
fn credential_state_is_added_without_save_details() {
    use crate::security::keyring::CredentialBackend;
    let file = CredentialBackend::File {
        path: PathBuf::from("/creds"),
    };
    let value = credential_state(json!({"abnormal": false}), &file);
    assert_eq!(
        value,
        json!({
            "abnormal": false,
            "credential_store": {"kind": "file", "path": "/creds"},
            "system_store": "unavailable",
        })
    );
    let system = credential_state(json!({}), &CredentialBackend::System);
    assert_eq!(system["credential_store"], json!({"kind": "system"}));
    assert!(system["system_store"].is_string());
}

#[test]
fn safety_reads_general_fields_and_scope() {
    let inputs = SafetyInputs {
        general: Some(json!({
            SIDECAR_CONFIRMATION: true,
            SIDECAR_APPROVAL_TIMEOUT: 180,
            SIDECAR_UNTIMED_CATEGORIES: ["shell", 3, "browser"],
            "max_iterations": 9,
        })),
        global_scope: ScopeValue::Restricted,
        thread: Some(Lookup::Thread(ScopeValue::Full)),
        terminal_logs_readable: false,
        cli_unattended_profile: RemotePermission::WorkspaceWrite,
    };
    assert_eq!(
        safety_json(&inputs),
        json!({
            "confirmation_enabled": true,
            "approval_timeout_seconds": 180,
            "untimed_card_categories": ["shell", "browser"],
            "access_scope": {"global": "restricted", "effective": "full", "source": "thread"},
            "terminal_logs_readable": false,
            "cli_unattended_profile": "workspace-write",
        })
    );
}

#[test]
fn safety_without_sidecar_gives_nulls_and_unreadable_override_is_restricted() {
    let inputs = SafetyInputs {
        general: None,
        global_scope: ScopeValue::Full,
        thread: Some(Lookup::Unavailable),
        terminal_logs_readable: true,
        cli_unattended_profile: RemotePermission::ReadOnly,
    };
    let value = safety_json(&inputs);
    assert_eq!(value["confirmation_enabled"], Value::Null);
    assert_eq!(value["approval_timeout_seconds"], Value::Null);
    assert_eq!(value["untimed_card_categories"], Value::Null);
    assert_eq!(
        value["access_scope"],
        json!({"global": "full", "effective": "restricted", "source": "unavailable"})
    );
}

#[test]
fn safety_without_thread_follows_global() {
    let inputs = SafetyInputs {
        general: None,
        global_scope: ScopeValue::Restricted,
        thread: None,
        terminal_logs_readable: false,
        cli_unattended_profile: RemotePermission::ReadOnly,
    };
    assert_eq!(
        safety_json(&inputs)["access_scope"],
        json!({"global": "restricted", "effective": "restricted", "source": "global"})
    );
}
