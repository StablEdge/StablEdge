use super::*;

fn report(code: i64, result: &str, detail: &str) -> Vec<u8> {
    format!("{{\"v\":1,\"code\":{code},\"result\":\"{result}\",\"detail\":\"{detail}\"}}\n")
        .into_bytes()
}

fn failed(outcome: HelperOutcome) -> (InstallFailure, String) {
    match outcome {
        HelperOutcome::Failed { failure, detail } => (failure, detail),
        HelperOutcome::Installed { .. } => panic!("expected a failure"),
    }
}

#[test]
fn success_needs_both_the_report_and_the_exit_code() {
    assert_eq!(
        parse_outcome(Some(0), &report(0, "ok", "")),
        HelperOutcome::Installed {
            detail: String::new()
        }
    );
    // 包管理器报了错但其实已经装好：小程序给 0 并带输出。
    assert_eq!(
        parse_outcome(Some(0), &report(0, "ok", "hook failed")),
        HelperOutcome::Installed {
            detail: "hook failed".to_owned()
        }
    );
    for exit in [None, Some(1), Some(21), Some(126)] {
        let (failure, _) = failed(parse_outcome(exit, &report(0, "ok", "")));
        assert_eq!(failure, InstallFailure::UnknownResult, "{exit:?}");
    }
}

#[test]
fn every_helper_code_has_its_own_failure() {
    let table = [
        (10, "bad_request", InstallFailure::BadRequest),
        (11, "bad_signature", InstallFailure::BadSignature),
        (12, "bad_package", InstallFailure::BadPackage),
        (13, "not_newer", InstallFailure::NotNewer),
        (14, "bad_system_state", InstallFailure::SystemState),
        (15, "unknown_key", InstallFailure::UnknownKey),
        (16, "package_held", InstallFailure::PackageHeld),
        (20, "pkg_manager_busy", InstallFailure::PkgManagerBusy),
        (21, "install_failed", InstallFailure::InstallFailed),
        (22, "no_space", InstallFailure::NoSpace),
        (23, "install_incomplete", InstallFailure::InstallIncomplete),
        (30, "already_running", InstallFailure::HelperBusy),
    ];
    let mut codes = std::collections::HashSet::new();
    for (code, result, expected) in table {
        let exit = i32::try_from(code).expect("small");
        let (failure, _) = failed(parse_outcome(Some(exit), &report(code, result, "")));
        assert_eq!(failure, expected, "{code}");
        assert!(codes.insert(failure.code()), "duplicate code for {code}");
        assert!(!failure.message().is_empty());
    }
}

#[test]
fn unknown_codes_are_other_errors() {
    for code in [1, 17, 24, 31, 99, -1] {
        let (failure, _) = failed(parse_outcome(Some(1), &report(code, "new_word", "")));
        assert_eq!(failure, InstallFailure::UnknownResult, "{code}");
    }
}

#[test]
fn pkexec_codes_only_count_without_a_report() {
    assert_eq!(
        failed(parse_outcome(Some(126), b"")).0,
        InstallFailure::AuthCancelled
    );
    assert_eq!(
        failed(parse_outcome(Some(127), b"\n\n")).0,
        InstallFailure::AuthFailed
    );
    assert_eq!(
        failed(parse_outcome(Some(1), b"")).0,
        InstallFailure::UnknownResult
    );
    assert_eq!(
        failed(parse_outcome(None, b"")).0,
        InstallFailure::UnknownResult
    );
    // 小程序写了结果时以结果为准。
    assert_eq!(
        failed(parse_outcome(Some(126), &report(21, "install_failed", ""))).0,
        InstallFailure::InstallFailed
    );
}

#[test]
fn only_the_last_non_empty_line_is_read() {
    let mut stdout = b"Reading package lists...\n".to_vec();
    stdout.extend(report(23, "install_incomplete", "dpkg half-configured"));
    stdout.extend(b"\n   \n");
    let (failure, detail) = failed(parse_outcome(Some(23), &stdout));
    assert_eq!(failure, InstallFailure::InstallIncomplete);
    assert_eq!(detail, "dpkg half-configured");

    let mut trailing_noise = report(0, "ok", "");
    trailing_noise.extend(b"not json\n");
    assert_eq!(
        failed(parse_outcome(Some(0), &trailing_noise)).0,
        InstallFailure::UnknownResult
    );
}

#[test]
fn malformed_reports_are_not_trusted() {
    for line in [
        "{\"v\":2,\"code\":0,\"result\":\"ok\",\"detail\":\"\"}",
        "{\"code\":0,\"result\":\"ok\",\"detail\":\"\"}",
        "{\"v\":1,\"code\":\"0\",\"result\":\"ok\",\"detail\":\"\"}",
        "{\"v\":1,\"result\":\"ok\"}",
        "[1,0]",
        "{\"v\":1,\"code\":0",
    ] {
        let (failure, _) = failed(parse_outcome(Some(0), line.as_bytes()));
        assert_eq!(failure, InstallFailure::UnknownResult, "{line}");
    }
    // 缺 detail 不影响结论。
    assert_eq!(
        parse_outcome(Some(0), b"{\"v\":1,\"code\":0,\"result\":\"ok\"}"),
        HelperOutcome::Installed {
            detail: String::new()
        }
    );
}

#[test]
fn details_are_cleaned_and_capped() {
    let long = "x".repeat(DETAIL_MAX_CHARS + 50);
    let (_, detail) = failed(parse_outcome(
        Some(21),
        &report(21, "install_failed", &long),
    ));
    assert_eq!(detail.chars().count(), DETAIL_MAX_CHARS);
    assert_eq!(clean_text("a\u{1b}[31mb\tc"), "a [31mb c");
}

#[test]
fn log_excerpts_keep_the_tail() {
    let mut raw = "a".repeat(DETAIL_MAX_CHARS).into_bytes();
    raw.extend(b"tail\n");
    let excerpt = log_excerpt(&raw);
    assert_eq!(excerpt.chars().count(), DETAIL_MAX_CHARS);
    assert!(excerpt.ends_with("tail"));
    assert_eq!(log_excerpt(b"short\n"), "short");
}

#[test]
fn retry_and_discard_rules() {
    assert!(!InstallFailure::PkgManagerBusy.retryable());
    assert!(InstallFailure::InstallFailed.retryable());
    assert!(InstallFailure::HelperBusy.retryable());
    assert!(InstallFailure::AuthCancelled.retryable());
    assert!(!InstallFailure::AuthFailed.retryable());
    assert!(!InstallFailure::InstallIncomplete.retryable());
    for failure in [
        InstallFailure::BadSignature,
        InstallFailure::BadPackage,
        InstallFailure::NotNewer,
    ] {
        assert!(failure.discards_package(), "{failure:?}");
    }
    for failure in [
        InstallFailure::InstallFailed,
        InstallFailure::PkgManagerBusy,
        InstallFailure::AuthCancelled,
        InstallFailure::UnknownKey,
    ] {
        assert!(!failure.discards_package(), "{failure:?}");
    }
    assert!(InstallFailure::InstallFailed.carries_detail());
    assert!(InstallFailure::InstallIncomplete.carries_detail());
    assert!(!InstallFailure::BadSignature.carries_detail());
}
