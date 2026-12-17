use super::*;
use crate::security::exec::OneshotTimeout;
use crate::terminal::outcome::{CodeSource, ShellEndReason};

fn output(stdout: &str, stderr: &str, exit_code: i32) -> OneshotOutput {
    OneshotOutput {
        stdout: stdout.into(),
        stderr: stderr.into(),
        exit_code,
        truncated: false,
    }
}

#[test]
fn exited_script_reports_its_process_code() {
    let result = exec_result(Ok(output("done\n", "", 3)), 120).unwrap();
    assert_eq!(result.exit_code, 3);
    assert_eq!(result.outcome, ShellOutcome::exited(3));
    assert_eq!(result.outcome.code_source, CodeSource::Process);
    assert_eq!(result.duration_ms, 120);
}

#[test]
fn timeout_keeps_the_partial_output_and_says_so() {
    let partial = output("step 1 ok\naccess_token=abc123\n", "warn: slow\n", -1);
    let timeout = OneshotError::Timeout(OneshotTimeout { secs: 30, partial });
    let result = exec_result(Err(timeout), 30_000).expect("timeout is a result, not an error");
    assert!(result.stdout.contains("step 1 ok"), "{}", result.stdout);
    assert!(
        result.stdout.contains("access_token=[REDACTED]"),
        "partial output is still redacted: {}",
        result.stdout
    );
    assert_eq!(result.stderr, "warn: slow\n");
    assert_eq!(result.outcome.reason, ShellEndReason::Timeout);
    assert_eq!(result.outcome.code, None);
    assert_eq!(result.outcome.code_source, CodeSource::Unavailable);
    assert_eq!(result.outcome.wait_secs, Some(30));
}

/// 真跑一个超时的脚本进程：部分输出要一路带到节点结果里。
#[tokio::test]
async fn a_real_timed_out_script_keeps_what_it_printed() {
    let cmd = if cfg!(target_os = "windows") {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/D", "/C", "echo partial-out& ping -n 30 127.0.0.1 >nul"]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", "echo partial-out; sleep 30"]);
        c
    };
    let raw = run_oneshot(cmd, 1, SHELL_OUTPUT_MAX_BYTES).await;
    let result = exec_result(raw, 1_000).expect("timeout is a result, not an error");
    assert!(result.stdout.contains("partial-out"), "{}", result.stdout);
    assert_eq!(result.outcome, ShellOutcome::timeout(1));
    assert_eq!(result.exit_code, -1);
}

#[test]
fn spawn_and_wait_failures_stay_errors() {
    let spawn = exec_result(Err(OneshotError::Spawn("not found".into())), 0)
        .err()
        .unwrap();
    assert_eq!(spawn.code, TASK_EXEC_FAILED);
    assert!(spawn.message.contains("task_node_exec_script.spawn"));
    let wait = exec_result(Err(OneshotError::Wait("broken".into())), 0)
        .err()
        .unwrap();
    assert!(wait.message.contains("task_node_exec_script.wait"));
}

#[test]
fn wire_shape_is_camel_case_with_a_snake_case_outcome() {
    let timeout = OneshotError::Timeout(OneshotTimeout {
        secs: 5,
        partial: output("", "", -1),
    });
    let json = serde_json::to_value(exec_result(Err(timeout), 5_000).unwrap()).unwrap();
    assert_eq!(json["exitCode"], -1);
    assert_eq!(json["durationMs"], 5_000);
    assert_eq!(json["outcome"]["reason"], "timeout");
    assert_eq!(json["outcome"]["code"], serde_json::Value::Null);
    assert_eq!(json["outcome"]["code_source"], "unavailable");
    assert_eq!(json["outcome"]["wait_secs"], 5);
}
