use super::*;

#[test]
fn merge_checks_ranges_with_the_gc_policy_constants() {
    let current = SandboxGcPolicy::default();
    let too_long = GcPolicyPatch {
        idle_days: Some(u64::from(MAX_IDLE_DAYS) + 1),
        ..GcPolicyPatch::default()
    };
    assert_eq!(
        merge(&current, &too_long).map(|_| ()),
        Err(SubagentWsError::OutOfRange {
            field: fields::IDLE_DAYS,
            min: u64::from(MIN_IDLE_DAYS),
            max: u64::from(MAX_IDLE_DAYS),
        })
    );
    let huge = GcPolicyPatch {
        max_repo_gb: Some(Some(u64::MAX)),
        ..GcPolicyPatch::default()
    };
    assert!(matches!(
        merge(&current, &huge),
        Err(SubagentWsError::OutOfRange { field, .. }) if field == fields::MAX_REPO_GB
    ));
}

#[test]
fn merge_reports_changed_fields_and_accepts_null_caps() {
    let current = SandboxGcPolicy::default();
    let patch = GcPolicyPatch {
        idle_days: Some(u64::from(current.idle_days)),
        max_repo_gb: Some(Some(20)),
        shadow_warn_gb: Some(None),
    };
    let merged = merge(&current, &patch)
        .map(|(next, changed)| (next.max_repo_gb, next.shadow_warn_gb, changed));
    assert_eq!(
        merged,
        Ok((
            Some(20),
            None,
            vec![fields::MAX_REPO_GB, fields::SHADOW_WARN_GB]
        ))
    );
}

#[test]
fn patch_lists_only_carried_fields() {
    assert!(GcPolicyPatch::default().is_empty());
    let patch = GcPolicyPatch {
        shadow_warn_gb: Some(None),
        ..GcPolicyPatch::default()
    };
    assert!(!patch.is_empty());
    assert_eq!(patch.fields(), vec![fields::SHADOW_WARN_GB]);
}
