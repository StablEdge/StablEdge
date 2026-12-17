use super::*;

const POLICIES: [WorkerExecutionPolicy; 3] = [
    WorkerExecutionPolicy::Sandbox,
    WorkerExecutionPolicy::Trusted,
    WorkerExecutionPolicy::Unrestricted,
];

#[test]
fn dev_unrestricted_accepts_only_unrestricted() {
    for policy in POLICIES {
        let result = ensure_isolation_policy(ISOLATION_DEV_UNRESTRICTED, policy);
        let expected_ok = policy == WorkerExecutionPolicy::Unrestricted;
        assert_eq!(result.is_ok(), expected_ok, "{policy:?}");
    }
}

#[test]
fn sandboxed_plugin_rejects_only_unrestricted() {
    for policy in POLICIES {
        let result = ensure_isolation_policy(ISOLATION_SANDBOXED_PLUGIN, policy);
        let expected_ok = policy != WorkerExecutionPolicy::Unrestricted;
        assert_eq!(result.is_ok(), expected_ok, "{policy:?}");
    }
}

#[test]
fn unknown_isolation_is_not_rejected_here() {
    for policy in POLICIES {
        assert!(ensure_isolation_policy("future_isolation", policy).is_ok());
    }
}

#[test]
fn mismatch_keeps_the_code_prefix_and_names_both_sides() {
    let prefix = format!("{PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH}{ERROR_DETAIL_SEPARATOR}");
    for policy in [
        WorkerExecutionPolicy::Sandbox,
        WorkerExecutionPolicy::Trusted,
    ] {
        let error = ensure_isolation_policy(ISOLATION_DEV_UNRESTRICTED, policy).unwrap_err();
        assert!(error.starts_with(&prefix), "{error}");
        assert!(error.contains("\"dev_unrestricted\""), "{error}");
        assert!(
            error.contains(&format!("\"{}\"", policy.as_str())),
            "{error}"
        );
    }
    assert_eq!(
        ensure_isolation_policy(ISOLATION_DEV_UNRESTRICTED, WorkerExecutionPolicy::Sandbox),
        Err(r#"PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH:worker isolation "dev_unrestricted" requires policy "unrestricted", got "sandbox""#.to_owned())
    );
    let error = ensure_isolation_policy(
        ISOLATION_SANDBOXED_PLUGIN,
        WorkerExecutionPolicy::Unrestricted,
    )
    .unwrap_err();
    assert_eq!(
        error,
        r#"PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH:worker isolation "sandboxed_plugin" does not accept policy "unrestricted", use "sandbox" or "trusted""#
    );
    assert_eq!(
        error.split(ERROR_DETAIL_SEPARATOR).next(),
        Some(PLUGIN_WORKER_ISOLATION_POLICY_MISMATCH)
    );
}
