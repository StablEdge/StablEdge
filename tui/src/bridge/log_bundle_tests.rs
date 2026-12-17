use std::path::PathBuf;

use serde_json::json;

use super::{offline_outcome, requested_dir, target_dir, LOG_BUNDLE_ARG};
use crate::protocol::codes;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|arg| (*arg).to_owned()).collect()
}

#[test]
fn requested_dir_reads_the_value_after_the_flag() {
    assert_eq!(requested_dir(&args(&["--no-mouse"])), None);
    assert_eq!(requested_dir(&args(&[LOG_BUNDLE_ARG])), Some(None));
    assert_eq!(
        requested_dir(&args(&[LOG_BUNDLE_ARG, "--no-mouse"])),
        Some(None)
    );
    assert_eq!(
        requested_dir(&args(&[LOG_BUNDLE_ARG, "out"])),
        Some(Some(PathBuf::from("out")))
    );
}

#[test]
fn target_dir_is_absolute_and_defaults_to_cwd() {
    let cwd = std::env::current_dir().expect("cwd");
    assert_eq!(target_dir(None), cwd);
    assert_eq!(target_dir(Some(PathBuf::from("out"))), cwd.join("out"));
    assert_eq!(target_dir(Some(cwd.clone())), cwd);
}

#[test]
fn offline_outcome_takes_the_last_json_line_on_success() {
    let line = json!({ "path": "/tmp/a.zip", "files": ["x"], "truncated": false }).to_string();
    let stdout = format!("\n{line}\n\n");
    let reply = offline_outcome(true, &stdout, "").expect("written");
    assert_eq!(reply["path"], "/tmp/a.zip");
}

#[test]
fn offline_outcome_reports_the_error_code_on_failure() {
    let stderr = format!("{}\n", codes::DIAG_DIR_INVALID);
    assert_eq!(
        offline_outcome(false, "", &stderr),
        Err(codes::DIAG_DIR_INVALID.to_owned())
    );
    // 成功但输出不是结果对象：按失败处理，没有错误码。
    assert_eq!(offline_outcome(true, "not json", ""), Err(String::new()));
}
