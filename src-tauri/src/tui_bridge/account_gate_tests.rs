use super::*;
use crate::tui_bridge::protocol::methods;

#[test]
fn login_methods_belong_here_only_in_the_team_build() {
    for method in [methods::AUTH_LOGIN, methods::AUTH_SELECT_COMPANY] {
        assert_eq!(handles(method), !cfg!(feature = "me"), "{method}");
    }
    assert!(!handles(methods::THREADS_LIST));
}

#[test]
fn account_capabilities_follow_the_flavor() {
    assert_eq!(CHANGE_PASSWORD_LISTED, !cfg!(feature = "me"));
    assert_eq!(team_capabilities().is_empty(), cfg!(feature = "me"));
    assert_eq!(services_capabilities().is_empty(), cfg!(feature = "me"));
}

#[test]
fn office_error_codes_follow_the_flavor() {
    // 字面值同客户端 `tui/src/protocol/team.rs`；Me 没有办公室，按不认识的模式回。
    let (not_office, conflict) = if cfg!(feature = "me") {
        ("TUI_BRIDGE_MODE_UNSUPPORTED", "TUI_BRIDGE_MODE_UNSUPPORTED")
    } else {
        (
            "TUI_BRIDGE_TEAM_NOT_OFFICE",
            "TUI_BRIDGE_TEAM_MODE_CONFLICT",
        )
    };
    assert_eq!(not_office_error().code, not_office);
    assert_eq!(office_mode_conflict_error().code, conflict);
}

#[cfg(feature = "me")]
#[test]
fn me_status_is_the_local_identity_without_account_fields() {
    let status = me_local::status();
    assert_eq!(status["logged_in"], true);
    assert_eq!(status["principal_kind"], "local");
    for field in ["username", "company_uuid", "company_name", "display_name"] {
        assert!(status.get(field).is_none(), "{field}");
    }
}

#[cfg(feature = "me")]
#[test]
fn me_has_no_login_hello() {
    assert!(login_hello().is_null());
}
