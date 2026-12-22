//! 登录 shell PATH：标记解析、回退目录、真起 `/bin/sh` 模拟登录 shell（杂讯 / 超时 / 失败）、forge 定位程序。

use super::*;
use std::ffi::OsString;
use std::os::unix::fs::PermissionsExt;

const SH: &str = "/bin/sh";

fn join(dirs: &[&Path]) -> OsString {
    std::env::join_paths(dirs).expect("join")
}

fn write_exec(path: &Path, mode: u32) {
    std::fs::write(path, b"#!/bin/sh\n").expect("write");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
}

#[test]
fn login_script_prints_path_between_the_markers() {
    assert!(LOGIN_SHELL_SCRIPT.contains(MARK_BEGIN));
    assert!(LOGIN_SHELL_SCRIPT.contains(MARK_END));
    assert!(LOGIN_SHELL_SCRIPT.contains("\"$PATH\""));
}

#[test]
fn marked_path_ignores_rc_noise_around_it() {
    let output =
        format!("Last login: today\n{MARK_BEGIN}  /opt/homebrew/bin:/usr/bin  {MARK_END}\nbye\n");
    assert_eq!(
        extract_marked_path(&output).as_deref(),
        Some("/opt/homebrew/bin:/usr/bin")
    );
    // rc 里也打印过一次开头标记时取最后一对。
    let twice = format!("{MARK_BEGIN}junk\n{MARK_BEGIN}/a:/b{MARK_END}");
    assert_eq!(extract_marked_path(&twice).as_deref(), Some("/a:/b"));
}

#[test]
fn missing_or_empty_markers_are_no_result() {
    assert_eq!(extract_marked_path("/usr/bin:/bin"), None);
    assert_eq!(extract_marked_path(&format!("{MARK_BEGIN}/usr/bin")), None);
    assert_eq!(
        extract_marked_path(&format!("{MARK_BEGIN}  {MARK_END}")),
        None
    );
}

#[test]
fn absolute_dirs_drop_relative_entries_and_duplicates() {
    assert_eq!(
        absolute_dirs("/opt/homebrew/bin:.:bin::/usr/bin:/opt/homebrew/bin/:/usr/bin"),
        vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/bin")
        ]
    );
}

#[test]
fn fallback_dirs_keep_only_existing_ones_fixed_first_then_home() {
    let home = Path::new("/Users/me");
    let present = [
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        home.join(".cargo/bin"),
        home.join(".local/bin"),
    ];
    let dirs = fallback_dirs(Some(home), |dir| present.iter().any(|p| p == dir));
    assert_eq!(
        dirs,
        vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            home.join(".local/bin"),
            home.join(".cargo/bin"),
        ]
    );
    assert!(fallback_dirs(None, |_| false).is_empty());
    let without_home = fallback_dirs(None, |_| true);
    assert_eq!(without_home.len(), FALLBACK_DIRS.len());
}

#[test]
fn login_output_wins_and_falls_back_only_when_unusable() {
    let fallback = || LoginPath {
        raw: None,
        dirs: vec![PathBuf::from("/opt/homebrew/bin")],
    };
    let ok = login_path_from(Some("/x/bin:/usr/bin".into()), fallback);
    assert_eq!(ok.raw.as_deref(), Some("/x/bin:/usr/bin"));
    assert_eq!(
        ok.dirs,
        vec![PathBuf::from("/x/bin"), PathBuf::from("/usr/bin")]
    );
    let failed = login_path_from(None, fallback);
    assert_eq!(failed, fallback());
    // 有输出但没有绝对目录：原始值仍给钩子，合并用回退目录。
    let odd = login_path_from(Some("bin".into()), fallback);
    assert_eq!(odd.raw.as_deref(), Some("bin"));
    assert_eq!(odd.dirs, fallback().dirs);
}

#[test]
fn fake_login_shell_output_is_parsed_despite_noise() {
    let script = format!("echo 'welcome!'; printf '%s%s%s\\n' '{MARK_BEGIN}' '/fake/bin:/usr/bin' '{MARK_END}'; echo tail");
    assert_eq!(
        run_login_shell(Path::new(SH), &["-c", &script], Duration::from_secs(5)).as_deref(),
        Some("/fake/bin:/usr/bin")
    );
}

#[test]
fn login_shell_marks_itself_as_resolving() {
    let script = format!("printf '%s%s%s' '{MARK_BEGIN}' \"${ENV_RESOLVING}\" '{MARK_END}'");
    assert_eq!(
        run_login_shell(Path::new(SH), &["-c", &script], Duration::from_secs(5)).as_deref(),
        Some(ENV_RESOLVING_VALUE)
    );
}

#[test]
fn slow_login_shell_is_killed_at_the_timeout() {
    let started = Instant::now();
    let result = run_login_shell(
        Path::new(SH),
        &["-c", "sleep 10"],
        Duration::from_millis(200),
    );
    assert_eq!(result, None);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "must not wait for the shell"
    );
}

#[test]
fn failing_or_missing_shell_is_no_result() {
    let script = format!("printf '%s%s%s' '{MARK_BEGIN}' /a '{MARK_END}'; exit 3");
    assert_eq!(
        run_login_shell(Path::new(SH), &["-c", &script], Duration::from_secs(5)),
        None
    );
    assert_eq!(
        run_login_shell(
            Path::new("/nonexistent/stabledge-shell"),
            &["-c", "true"],
            Duration::from_secs(1)
        ),
        None
    );
}

#[test]
fn find_in_path_takes_the_first_executable_in_order() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    write_exec(&a.path().join("gh"), 0o644);
    write_exec(&b.path().join("gh"), 0o755);
    let path = join(&[a.path(), Path::new("relative"), b.path()]);
    assert_eq!(find_in_path("gh", &path), Some(b.path().join("gh")));
    write_exec(&a.path().join("gh"), 0o755);
    assert_eq!(find_in_path("gh", &path), Some(a.path().join("gh")));
    assert_eq!(find_in_path("glab", &path), None);
    assert_eq!(find_in_path("./gh", &path), None);
    assert_eq!(find_in_path("", &path), None);
}

/// 单测里不起用户的登录 shell：解析结果就是回退目录，同步与异步取到的一致。
#[tokio::test]
async fn tests_never_run_the_users_login_shell() {
    let sync = tokio::task::spawn_blocking(search_dirs).await.unwrap();
    assert_eq!(sync, fallback_only().dirs);
    assert_eq!(search_dirs_async().await, sync);
    assert_eq!(login_shell_path().await, None);
}
