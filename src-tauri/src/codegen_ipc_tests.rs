use super::*;

#[test]
fn ts_output_contains_all_entries() {
    let ts = generate_ts();
    let all_entries: Vec<_> = [
        &host_events()[..],
        agent_sse_events::ALL,
        worker_kinds::ALL,
        ui_events::ALL,
        windows::ALL,
        routes::ALL,
    ]
    .concat();
    for &(_, value) in &all_entries {
        assert!(ts.contains(value), "TS output missing: {value}");
    }
}

#[test]
fn shell_outcome_constants_are_generated_for_both_sides() {
    let (ts, py) = (generate_ts(), generate_py());
    assert!(ts.contains("export const SHELL_END_REASON = {"));
    assert!(py.contains("SHELL_END_REASON_EXITED: Final[str] = \"exited\""));
    assert!(py.contains("SHELL_END_LINE_TAG: Final[str] = \"shell_end\""));
    assert!(ts.contains("export const TOOL_RESULT_FRAME = {\n  EXECUTED_FIELD: \"executed\","));
    assert!(py.contains("TOOL_RESULT_FRAME_EXECUTED_FIELD: Final[str] = \"executed\""));
    for (_, title, entries) in tool_result_tables() {
        assert_eq!(py.matches(&format!("# {title}\n")).count(), 1, "{title}");
        for &(_, value) in entries {
            assert!(ts.contains(&format!("\"{value}\"")), "TS missing {value}");
            assert!(py.contains(&format!("\"{value}\"")), "Py missing {value}");
        }
    }
}

#[test]
fn browser_login_statuses_are_generated_for_python() {
    let py = generate_py();
    assert!(py.contains(
        "BROWSER_LOGIN_STATUS_NEEDS_ACCOUNT_CHOICE: Final[str] = \"needs_account_choice\"\n"
    ));
    for &(name, value) in browser_login_status::ALL {
        let line = format!("BROWSER_LOGIN_STATUS_{name}: Final[str] = \"{value}\"\n");
        assert!(py.contains(&line), "Py missing {name}");
    }
}

/// 管道接管后 sidecar 不再收 HTTP，宿主全局令牌的头名、环境变量名不再生成。
#[test]
fn retired_sidecar_auth_constants_are_not_generated() {
    let py = generate_py();
    assert!(!py.contains("SIDECAR_AUTH_"));
    assert!(!py.contains("x-stabledge-sidecar-token"));
}

#[test]
fn sidecar_pipe_constants_are_generated() {
    use crate::ipc::{sidecar_pipe, sidecar_pipe_codes};
    let (ts, py) = (generate_ts(), generate_py());
    assert!(py.contains("SIDECAR_PIPE_MAX_PAYLOAD_BYTES: Final[int] = 8388608\n"));
    assert!(py.contains("SIDECAR_PIPE_KIND_REQ: Final[str] = \"req\"\n"));
    assert!(py.contains("SIDECAR_PIPE_METHOD_NET_UPSTREAM: Final[str] = \"net.upstream\"\n"));
    for &(name, value) in sidecar_pipe::NUMBERS {
        assert!(py.contains(&format!("SIDECAR_PIPE_{name}: Final[int] = {value}\n")));
    }
    for &(name, value) in sidecar_pipe_codes::ALL {
        let line = format!("SIDECAR_PIPE_ERROR_{name}: Final[str] = \"{value}\"\n");
        assert!(py.contains(&line), "Py missing {name}");
        assert!(
            ts.contains(&format!("  {name}: \"{value}\",\n")),
            "TS missing {name}"
        );
    }
    assert!(
        !ts.contains("\"net.upstream\""),
        "frame constants stay Python-only"
    );
}

#[test]
fn sleep_worker_kind_is_generated_for_both_sides() {
    let (ts, py) = (generate_ts(), generate_py());
    assert!(ts.contains("  SLEEP: \"sleep\",\n"));
    assert!(py.contains("WORKER_KIND_SLEEP: Final[str] = \"sleep\"\n"));
}

#[test]
fn py_output_contains_all_entries() {
    let py = generate_py();
    let all_entries: Vec<_> = [
        &host_events()[..],
        agent_sse_events::ALL,
        worker_kinds::ALL,
        ui_events::ALL,
        windows::ALL,
        routes::ALL,
    ]
    .concat();
    for &(_, value) in &all_entries {
        assert!(py.contains(value), "Python output missing: {value}");
    }
}
