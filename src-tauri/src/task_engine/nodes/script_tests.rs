use super::*;
use crate::terminal::outcome::ShellOutcome;

fn result(exit_code: i32, stdout: &str, stderr: &str, outcome: ShellOutcome) -> TaskNodeExecResult {
    TaskNodeExecResult {
        exit_code,
        stdout: stdout.into(),
        stderr: stderr.into(),
        truncated: false,
        duration_ms: 0,
        outcome,
    }
}

#[test]
fn success_outputs_match_the_gui_runner() {
    let out = settle(result(0, "hi", "", ShellOutcome::exited(0))).expect("exit 0 succeeds");
    assert_eq!(out.get(ports::TRIGGER), Some(&Value::Bool(true)));
    assert_eq!(out.get(node_ports::STDOUT), Some(&Value::from("hi")));
    assert_eq!(out.get(node_ports::EXIT_CODE), Some(&Value::from(0)));
    assert_eq!(out.get(node_ports::TRUNCATED), Some(&Value::Bool(false)));
}

#[test]
fn non_zero_exit_carries_stderr_or_stdout_snippet() {
    let Err(NodeError::Failed(text)) =
        settle(result(2, "out", "  boom  ", ShellOutcome::exited(2)))
    else {
        panic!("exit 2 fails");
    };
    let rendered = text.render();
    assert!(rendered.contains(keys::SCRIPT_EXIT_OUTPUT), "{rendered}");
    assert!(rendered.contains(r#""detail":"boom""#), "{rendered}");
    let Err(NodeError::Failed(text)) = settle(result(3, "only out", "", ShellOutcome::exited(3)))
    else {
        panic!("exit 3 fails");
    };
    assert!(text.render().contains(r#""detail":"only out""#));
    let Err(NodeError::Failed(text)) = settle(result(1, " ", "", ShellOutcome::exited(1))) else {
        panic!("exit 1 fails");
    };
    let rendered = text.render();
    assert!(rendered.contains(keys::SCRIPT_EXIT) && !rendered.contains(params::DETAIL));
}

#[test]
fn snippet_is_capped() {
    let long = "x".repeat(STDERR_SNIPPET_MAX + 50);
    let text = exit_text(&result(1, "", &long, ShellOutcome::exited(1)));
    let detail = "x".repeat(STDERR_SNIPPET_MAX);
    assert!(text.render().contains(&format!(r#""detail":"{detail}""#)));
}

#[test]
fn host_timeout_is_a_node_timeout() {
    let timed_out = settle(result(-1, "partial", "", ShellOutcome::timeout(7)));
    assert_eq!(timed_out, Err(NodeError::Timeout { limit_ms: 7_000 }));
}
