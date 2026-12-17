use super::*;

#[test]
fn shell_timeout_defaults_to_sixty_seconds() {
    assert_eq!(clamp_shell_timeout(None), 60);
}

#[test]
fn shell_timeout_allows_long_running_installs() {
    assert_eq!(clamp_shell_timeout(Some(1800)), 1800);
}

#[test]
fn shell_timeout_is_capped() {
    assert_eq!(
        clamp_shell_timeout(Some(SHELL_EXECUTE_MAX_TIMEOUT_SECS + 1)),
        SHELL_EXECUTE_MAX_TIMEOUT_SECS
    );
}

/// 抽取锁值：截断上限与超时上限是持久化到 run 记录的协议口径，
/// 不允许被无意改动。
#[test]
fn exec_limit_lock_values() {
    assert_eq!(SHELL_EXECUTE_MAX_TIMEOUT_SECS, 3600);
    assert_eq!(SHELL_OUTPUT_MAX_BYTES, 32_768);
}

#[test]
fn truncate_keeps_short_strings() {
    let mut s = "hello".to_string();
    assert!(!truncate_at_char_boundary(&mut s, 10, "..."));
    assert_eq!(s, "hello");
}

#[test]
fn truncate_respects_utf8_boundaries() {
    // "中" 为 3 字节；上限落在字符中间时回退到边界。
    let mut s = "a中文".to_string();
    assert!(truncate_at_char_boundary(&mut s, 2, "..."));
    assert_eq!(s, "a...");
}

/// 线上崩溃复现（host-panic `is_char_boundary`）：中文输出超过
/// `SHELL_OUTPUT_MAX_BYTES` 且上限恰好切在多字节字符中间时，
/// 截断必须回退而不是 panic。32768 % 3 != 0，纯中文串必然命中。
#[test]
fn truncate_survives_multibyte_output_over_shell_limit() {
    let mut s = "中".repeat(SHELL_OUTPUT_MAX_BYTES / 3 + 16);
    assert!(
        !s.is_char_boundary(SHELL_OUTPUT_MAX_BYTES),
        "前提：上限落在字符中间"
    );
    assert!(truncate_at_char_boundary(
        &mut s,
        SHELL_OUTPUT_MAX_BYTES,
        STDOUT_TRUNCATED_SUFFIX
    ));
    assert!(s.ends_with(STDOUT_TRUNCATED_SUFFIX));
    assert!(s.len() <= SHELL_OUTPUT_MAX_BYTES + STDOUT_TRUNCATED_SUFFIX.len());
}

#[tokio::test]
async fn run_oneshot_collects_exit_code_and_output() {
    let cmd = if cfg!(target_os = "windows") {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/D", "/C", "echo hello"]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", "echo hello"]);
        c
    };
    let out = run_oneshot(cmd, 30, SHELL_OUTPUT_MAX_BYTES).await;
    let out = match out {
        Ok(o) => o,
        Err(OneshotError::Spawn(e)) => panic!("spawn: {e}"),
        Err(OneshotError::Wait(e)) => panic!("wait: {e}"),
        Err(OneshotError::Timeout(t)) => panic!("timeout: {}", t.secs),
    };
    assert_eq!(out.exit_code, 0);
    assert!(out.stdout.contains("hello"));
    assert!(!out.truncated);
}

#[tokio::test]
async fn run_oneshot_live_mirrors_output_into_live_buffer() {
    let cmd = if cfg!(target_os = "windows") {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/D", "/C", "echo live-out & echo live-err 1>&2"]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", "echo live-out; echo live-err 1>&2"]);
        c
    };
    let sink = LiveSink::open("t-exec-live").expect("sink");
    let out = run_oneshot_live(cmd, 30, SHELL_OUTPUT_MAX_BYTES, Some(sink)).await;
    assert!(matches!(out, Ok(ref o) if o.stdout.contains("live-out")));
    let chunk = super::super::exec_live::read_live("t-exec-live", 0, 0).await;
    assert!(chunk.done);
    let joined: String = chunk.segments.iter().map(|s| s.text.as_str()).collect();
    assert!(joined.contains("live-out"), "{joined}");
    assert!(chunk
        .segments
        .iter()
        .any(|s| s.stream == LiveStream::Stderr && s.text.contains("live-err")));
}

#[tokio::test]
async fn run_oneshot_times_out() {
    let cmd = if cfg!(target_os = "windows") {
        // 注意不要带 `>nul`：`>` 是 cmd 特殊字符，会让 /C 保留外层引号、
        // 整串被当作文件名秒退（返回非 Timeout），测试失真。
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/D", "/C", "ping -n 30 127.0.0.1"]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", "sleep 30"]);
        c
    };
    let res = run_oneshot(cmd, 1, SHELL_OUTPUT_MAX_BYTES).await;
    assert!(matches!(res, Err(OneshotError::Timeout(ref t)) if t.secs == 1));
}

/// 超时回收不丢现场：回收前已打印的内容随 Timeout 带回，退出码为未知。
#[tokio::test]
async fn run_oneshot_timeout_carries_partial_output() {
    let cmd = if cfg!(target_os = "windows") {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/D", "/C", "echo partial-out & ping -n 30 127.0.0.1"]);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", "echo partial-out; sleep 30"]);
        c
    };
    let Err(OneshotError::Timeout(t)) = run_oneshot(cmd, 2, SHELL_OUTPUT_MAX_BYTES).await else {
        panic!("expected timeout");
    };
    assert_eq!(t.secs, 2);
    assert_eq!(t.partial.exit_code, UNKNOWN_EXIT_CODE);
    assert!(t.partial.stdout.contains("partial-out"));
}
