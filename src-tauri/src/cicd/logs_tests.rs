use super::*;
use crate::cicd::types::CicdStep;

#[test]
fn clean_strips_ansi_sections_and_timestamps() {
    let raw = "2024-05-01T10:00:00.1234567Z \x1b[31mboom\x1b[0m\r\nsection_start:1700000000:build_script\rnext";
    let out = clean(raw);
    assert_eq!(out, "boom\n\nnext");
}

#[test]
fn redact_removes_platform_tokens_and_url_credentials() {
    let token = format!("ghp_{}", "a".repeat(36));
    let text = format!("push https://user:pw@github.com/x.git with {token} ok ***");
    let out = redact(&text);
    assert!(!out.contains("user:pw"));
    assert!(!out.contains(&token));
    assert!(out.contains("***"));
    assert!(out.contains("https://[REDACTED]@github.com"));
}

#[test]
fn excerpt_keeps_short_logs_whole() {
    let (out, cut) = excerpt("a\nb", 100);
    assert_eq!(out, "a\nb");
    assert!(!cut);
}

#[test]
fn excerpt_includes_first_error_and_tail() {
    let mut lines: Vec<String> = (0..200).map(|i| format!("line {i}")).collect();
    lines[20] = "##[error]Process completed with exit code 1".into();
    let text = lines.join("\n");
    let (out, cut) = excerpt(&text, 400);
    assert!(cut);
    assert!(out.contains("##[error]"));
    assert!(out.contains("line 199"));
    assert!(out.len() <= 400 + GAP_MARKER.len());
}

#[test]
fn excerpt_handles_single_huge_line() {
    let text = "x".repeat(1000);
    let (out, cut) = excerpt(&text, 100);
    assert!(cut);
    assert_eq!(out.len(), 100);
}

#[test]
fn file_refs_strip_runner_prefix_and_require_local_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir_all(dir.path().join("src/app")).expect("mkdir");
    std::fs::write(dir.path().join("src/app/main.ts"), "x").expect("write");
    let log = "/home/runner/work/demo/demo/src/app/main.ts:12:5 - error TS2304\n\
               D:\\a\\demo\\demo\\src\\app\\main.ts(30,2): error\n\
               missing/file.ts:3:1 error\n\
               ../../etc/passwd:1";
    let refs = file_refs(log, dir.path());
    assert_eq!(
        refs,
        vec![
            CicdFileRef {
                path: "src/app/main.ts".into(),
                line: 12,
                column: Some(5)
            },
            CicdFileRef {
                path: "src/app/main.ts".into(),
                line: 30,
                column: Some(2)
            },
        ]
    );
}

#[test]
fn failed_step_picks_first_failed() {
    let step = |n: u32, name: &str, state| CicdStep {
        number: n,
        name: name.into(),
        state,
        started_at: None,
        completed_at: None,
    };
    let job = CicdJob {
        id: "1".into(),
        name: "test".into(),
        stage: None,
        state: CicdRunState::Failed,
        web_url: None,
        started_at: None,
        completed_at: None,
        runner_labels: vec![],
        steps: vec![
            step(1, "checkout", CicdRunState::Success),
            step(2, "npm test", CicdRunState::Failed),
            step(3, "upload", CicdRunState::Skipped),
        ],
        playable: false,
    };
    assert_eq!(failed_step(&job).as_deref(), Some("npm test"));
}
