use super::{
    AppArmorProfileAdvice, AppArmorProfileFacts, AppArmorProfileReport, GroupLimitsReport,
    SandboxStatus, SandboxSystemSupport, REASON_NOT_APPLICABLE,
};

#[test]
fn not_applicable_answer_says_so_in_both_reason_and_system() {
    let status = SandboxStatus::not_applicable();
    assert!(!status.usable);
    assert_eq!(status.reason.as_deref(), Some(REASON_NOT_APPLICABLE));
    assert_eq!(status.system, SandboxSystemSupport::NotApplicable);
    assert_eq!(status.apparmor, None);
    assert_eq!(status.group_limits, None);
}

#[test]
fn not_applicable_answer_serializes_with_stable_names() {
    assert_eq!(
        serde_json::to_value(SandboxStatus::not_applicable()).expect("serialize"),
        serde_json::json!({
            "usable": false,
            "reason": "NOT_APPLICABLE",
            "system": "not_applicable",
            "apparmor": null,
            "groupLimits": null,
        })
    );
}

#[test]
fn full_report_serializes_with_stable_names() {
    let status = SandboxStatus {
        usable: false,
        reason: Some("SBX_USERNS_APPARMOR".to_owned()),
        system: SandboxSystemSupport::Verified,
        apparmor: Some(AppArmorProfileReport {
            facts: AppArmorProfileFacts {
                installed: true,
                disabled: false,
                matches_packaged: Some(false),
                packaged_copy_saved: true,
                packaged_available: true,
            },
            advice: AppArmorProfileAdvice::RestorePackaged,
        }),
        group_limits: Some(GroupLimitsReport {
            memory_enforced: false,
            cpu_enforced: true,
            reason: None,
        }),
    };
    assert_eq!(
        serde_json::to_value(status).expect("serialize"),
        serde_json::json!({
            "usable": false,
            "reason": "SBX_USERNS_APPARMOR",
            "system": "verified",
            "apparmor": {
                "facts": {
                    "installed": true,
                    "disabled": false,
                    "matchesPackaged": false,
                    "packagedCopySaved": true,
                    "packagedAvailable": true,
                },
                "advice": "restore_packaged",
            },
            "groupLimits": {
                "memoryEnforced": false,
                "cpuEnforced": true,
                "reason": null,
            },
        })
    );
}

#[test]
fn every_enum_value_is_lower_snake_case() {
    let advice = [
        (AppArmorProfileAdvice::Install, "install"),
        (AppArmorProfileAdvice::ReinstallPackage, "reinstall_package"),
        (AppArmorProfileAdvice::Enable, "enable"),
        (AppArmorProfileAdvice::RestorePackaged, "restore_packaged"),
        (AppArmorProfileAdvice::Reload, "reload"),
    ];
    for (value, expected) in advice {
        assert_eq!(
            serde_json::to_value(value).expect("serialize"),
            serde_json::json!(expected)
        );
    }
    let system = [
        (SandboxSystemSupport::NotApplicable, "not_applicable"),
        (SandboxSystemSupport::Verified, "verified"),
        (SandboxSystemSupport::Unverified, "unverified"),
    ];
    for (value, expected) in system {
        assert_eq!(
            serde_json::to_value(value).expect("serialize"),
            serde_json::json!(expected)
        );
    }
}
