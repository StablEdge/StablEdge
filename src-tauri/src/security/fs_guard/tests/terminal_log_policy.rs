//! terminal 日志的读取策略：用户关闭「允许 Agent 读取我的终端日志」后只放行 Agent
//! 自己的日志；读出内容一律脱敏。

use super::*;
use crate::security::fs_guard::terminal_log::{redact_terminal_log, ERROR_TERMINAL_LOG_HIDDEN};
use crate::terminal::constants::{LOG_DIR_COMPONENTS, SESSION_LOG_HEADER_PREFIX};

const SECRET: &str = "sk-abcdefghijklmnopqrstuvwxyz0123";
const AGENT_SESSION: &str = "term-1-1.txt";
const ONESHOT: &str = "oneshot-call_1.txt";
const USER_SESSION: &str = "term-2-2.txt";
const LEGACY: &str = "term-3-3.txt";
const SPOOFED: &str = "term-4-4.txt";

fn header(owner: &str, cwd: &str) -> String {
    format!(
        "{SESSION_LOG_HEADER_PREFIX} owner={owner} kind=persistent shell=power_shell cwd={cwd}\n"
    )
}

/// 返回 guard 与日志目录；目录里放好五种归属的日志。
fn guard_with_logs(tmp: &Path, reads_user_logs: bool) -> (FileSecurityGuard, PathBuf) {
    let kb = tmp.join("kb");
    std::fs::create_dir_all(&kb).unwrap();
    let dir = LOG_DIR_COMPONENTS
        .iter()
        .fold(tmp.join("projects").join("proj"), |dir, seg| dir.join(seg));
    std::fs::create_dir_all(&dir).unwrap();
    let files = [
        (
            AGENT_SESSION,
            format!("{}agent out {SECRET}\n", header("agent", "C:\\p")),
        ),
        (ONESHOT, format!("oneshot out {SECRET}\n")),
        (
            USER_SESSION,
            format!("{}user out\n", header("user", "C:\\p")),
        ),
        (LEGACY, "legacy out without header\n".to_string()),
        // cwd 里出现 owner=agent 字样不能冒充 Agent 日志。
        (
            SPOOFED,
            format!("{}spoof\n", header("user", "C:\\x owner=agent y")),
        ),
    ];
    for (name, body) in files {
        std::fs::write(dir.join(name), body).unwrap();
    }
    let mut guard = make_restricted_guard(tmp, &kb, &tmp.join("conversations"));
    guard.agent_reads_user_terminal_logs = reads_user_logs;
    (guard, dir)
}

fn read_options() -> FileReadRangeOptions {
    FileReadRangeOptions {
        offset: 0,
        limit: None,
        max_bytes: FILE_READ_RANGE_MAX_BYTES,
        bounded: true,
    }
}

async fn read(guard: &FileSecurityGuard, path: &Path) -> Result<String, SecurityError> {
    guard
        .read_file_range_with_encoding(path.to_str().unwrap(), None, None, read_options())
        .await
        .map(|result| result.content)
}

async fn listed_names(guard: &FileSecurityGuard, dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = guard
        .list_dir_bounded(dir.to_str().unwrap(), false, None, 1, 50)
        .await
        .expect("list log dir")
        .entries
        .into_iter()
        .map(|entry| entry.path)
        .collect();
    names.sort();
    names
}

#[tokio::test]
async fn default_config_lets_agent_read_user_terminal_logs() {
    let user_root = tempfile::tempdir().expect("tempdir");
    assert!(UserConfig::default_config(user_root.path()).agent_reads_user_terminal_logs);
    let tmp = tempdir().expect("tempdir");
    let (guard, dir) = guard_with_logs(tmp.path(), true);

    for name in [USER_SESSION, LEGACY, SPOOFED, AGENT_SESSION, ONESHOT] {
        assert!(read(&guard, &dir.join(name)).await.is_ok(), "{name}");
    }
    assert_eq!(listed_names(&guard, &dir).await.len(), 5);
}

#[tokio::test]
async fn switch_off_hides_user_logs_but_keeps_agent_logs() {
    let tmp = tempdir().expect("tempdir");
    let (guard, dir) = guard_with_logs(tmp.path(), false);

    for name in [USER_SESSION, LEGACY, SPOOFED] {
        let err = read(&guard, &dir.join(name)).await.expect_err(name);
        assert!(
            err.to_string().contains(ERROR_TERMINAL_LOG_HIDDEN),
            "{name}: {err}"
        );
    }
    for name in [AGENT_SESSION, ONESHOT] {
        assert!(read(&guard, &dir.join(name)).await.is_ok(), "{name}");
    }

    let mut expected = vec![ONESHOT.to_string(), AGENT_SESSION.to_string()];
    expected.sort();
    assert_eq!(listed_names(&guard, &dir).await, expected);
}

#[tokio::test]
async fn terminal_log_reads_are_redacted() {
    let tmp = tempdir().expect("tempdir");
    let (guard, dir) = guard_with_logs(tmp.path(), true);

    for name in [AGENT_SESSION, ONESHOT] {
        let content = read(&guard, &dir.join(name)).await.unwrap();
        assert!(!content.contains(SECRET), "{name} leaked: {content}");
        assert!(content.contains("out"), "{name} lost its text: {content}");
    }
}

#[test]
fn redaction_only_applies_inside_the_log_subtree() {
    let base = Path::new(r"C:\ws");
    let outside = base.join("notes.txt");
    let body = format!("key {SECRET}");
    assert_eq!(redact_terminal_log(&outside, body.clone()), body);

    let inside = LOG_DIR_COMPONENTS
        .iter()
        .fold(base.to_path_buf(), |dir, seg| dir.join(seg))
        .join(ONESHOT);
    assert!(!redact_terminal_log(&inside, body).contains(SECRET));
}

#[tokio::test]
async fn search_view_drops_lines_from_hidden_logs() {
    let tmp = tempdir().expect("tempdir");
    let (guard, dir) = guard_with_logs(tmp.path(), false);
    let printed = dir.to_string_lossy().to_string();
    let line = |name: &str, sep: char| format!("{}{sep}1{sep}out", dir.join(name).display());
    let stdout = [
        line(USER_SESSION, ':'),
        line(LEGACY, '-'),
        line(AGENT_SESSION, ':'),
        dir.join(SPOOFED).display().to_string(),
        "--".to_string(),
        line(ONESHOT, '-'),
    ]
    .join("\n");

    let view = guard
        .terminal_log_policy()
        .search_view(&dir, &printed)
        .await
        .expect("log subtree yields a view");
    let kept = view.apply(&stdout);
    assert_eq!(
        kept,
        [
            line(AGENT_SESSION, ':'),
            "--".to_string(),
            line(ONESHOT, '-')
        ]
        .join("\n")
    );
}

#[tokio::test]
async fn search_view_is_skipped_when_switch_is_on_or_outside_logs() {
    let tmp = tempdir().expect("tempdir");
    let (guard_on, dir) = guard_with_logs(tmp.path(), true);
    let printed = dir.to_string_lossy().to_string();
    assert!(guard_on
        .terminal_log_policy()
        .search_view(&dir, &printed)
        .await
        .is_none());

    let (guard_off, _) = guard_with_logs(tmp.path(), false);
    let project = tmp.path().join("projects").join("proj");
    assert!(guard_off
        .terminal_log_policy()
        .search_view(&project, &project.to_string_lossy())
        .await
        .is_none());
}
