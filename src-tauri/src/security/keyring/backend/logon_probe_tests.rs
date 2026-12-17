//! 登录会话探测的单测。只测返回码分类和目标名；真实探测的结果取决于跑测试的会话
//! （交互式桌面、CI 服务账号、SSH 都不一样），不在单测里断言。

use super::logon_probe::{
    classify, probe, probe_target, LogonCredentials, NO_CREDENTIAL_SET_REASON, PROBE_TARGET_SUFFIX,
};
use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_INVALID_FLAGS, ERROR_NOT_FOUND, ERROR_NO_SUCH_LOGON_SESSION,
};

#[test]
fn only_no_such_logon_session_means_no_credential_set() {
    assert_eq!(
        classify(Some(ERROR_NO_SUCH_LOGON_SESSION)),
        LogonCredentials::NoCredentialSet
    );
}

#[test]
fn not_found_and_success_mean_available() {
    assert_eq!(classify(Some(ERROR_NOT_FOUND)), LogonCredentials::Available);
    assert_eq!(classify(None), LogonCredentials::Available);
}

#[test]
fn other_errors_keep_the_system_store() {
    for code in [ERROR_ACCESS_DENIED, ERROR_INVALID_FLAGS] {
        assert_eq!(classify(Some(code)), LogonCredentials::Unknown(code));
    }
}

#[test]
fn probe_target_is_service_plus_suffix_and_nul_terminated() {
    let target = probe_target("StablEdge");
    assert_eq!(target.last(), Some(&0));
    let text = String::from_utf16(&target[..target.len() - 1]).expect("utf-16");
    assert_eq!(text, format!("StablEdge{PROBE_TARGET_SUFFIX}"));
    assert!(!text.contains('\0'));
}

/// keyring 的目标名是 `<条目名>.<服务名>`；探测名以服务名开头、不含 `.<服务名>` 结尾，撞不上。
#[test]
fn probe_target_never_matches_a_keyring_target() {
    let service = "svc";
    let text = String::from_utf16_lossy(&probe_target(service));
    assert!(!text
        .trim_end_matches('\0')
        .ends_with(&format!(".{service}")));
}

/// 写进日志的原因带上系统错误名，方便对照微软文档。
#[test]
fn no_credential_set_reason_names_the_error() {
    assert!(NO_CREDENTIAL_SET_REASON.contains("ERROR_NO_SUCH_LOGON_SESSION"));
}

/// 真实读一次：不论跑在什么会话里都要能返回，而且不留下任何条目（只读）。
#[test]
fn real_probe_returns_without_side_effects() {
    let service = "stabledge-unit-test-logon-probe";
    let first = probe(service);
    let second = probe(service);
    assert_eq!(first, second, "probing twice must not change the answer");
}
