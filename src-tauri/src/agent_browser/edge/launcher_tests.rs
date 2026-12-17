use super::*;
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

/// 等子进程退出 / 管道 EOF 的上限。
const EXIT_GUARD: Duration = Duration::from_secs(10);

fn cmd_exe() -> PathBuf {
    std::env::var_os("ComSpec")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows\System32\cmd.exe"))
}

#[test]
fn plain_args_are_left_alone() {
    assert_eq!(quote_arg("--headless=new"), "--headless=new");
    assert_eq!(quote_arg("about:blank"), "about:blank");
}

#[test]
fn args_with_spaces_or_quotes_are_quoted_by_msvc_rules() {
    assert_eq!(quote_arg(""), "\"\"");
    assert_eq!(
        quote_arg(r"--user-data-dir=C:\Users\A B\edge"),
        r#""--user-data-dir=C:\Users\A B\edge""#
    );
    // 末尾反斜杠在加外层引号时要加倍，否则收尾引号会被当成字面量。
    assert_eq!(quote_arg(r"C:\A B\"), r#""C:\A B\\""#);
    // 引号前的反斜杠加倍并转义引号本身。
    assert_eq!(quote_arg(r#"a\"b"#), r#""a\\\"b""#);
}

#[test]
fn command_line_starts_with_the_quoted_program() {
    let line = command_line(
        Path::new(r"C:\Program Files\Edge\msedge.exe"),
        &["--remote-debugging-pipe".to_string(), "x y".to_string()],
    );
    assert_eq!(
        line,
        r#""C:\Program Files\Edge\msedge.exe" --remote-debugging-pipe "x y""#
    );
}

#[test]
fn crt_block_has_count_then_flags_then_packed_handles() {
    const HANDLE_BYTES: usize = std::mem::size_of::<isize>();
    let fds = [
        (CRT_FOPEN | CRT_FDEV, 0x10),
        (CRT_FOPEN | CRT_FDEV, 0x10),
        (CRT_FOPEN, 0x20),
        (CRT_FOPEN | CRT_FPIPE, 0x30),
        (CRT_FOPEN | CRT_FPIPE, 0x40),
    ];
    let block = crt_stdio_block(&fds);
    assert_eq!(block.len(), 4 + CRT_FD_COUNT + CRT_FD_COUNT * HANDLE_BYTES);
    assert_eq!(i32::from_ne_bytes(block[..4].try_into().unwrap()), 5);
    assert_eq!(
        &block[4..4 + CRT_FD_COUNT],
        &[0x41, 0x41, 0x01, 0x09, 0x09],
        "fd 3/4 must be flagged FOPEN|FPIPE"
    );
    let handles_at = 4 + CRT_FD_COUNT;
    for (index, (_, expected)) in fds.iter().enumerate() {
        let start = handles_at + index * HANDLE_BYTES;
        let bytes = block[start..start + HANDLE_BYTES].try_into().unwrap();
        assert_eq!(isize::from_ne_bytes(bytes), *expected, "fd {index}");
    }
}

#[test]
fn inherit_list_is_deduplicated_in_order() {
    let fds = [(0, 1), (0, 1), (0, 2), (0, 3), (0, 4)];
    let list: Vec<isize> = inherit_list(&fds)
        .into_iter()
        .map(|h| h.0 as isize)
        .collect();
    assert_eq!(list, vec![1, 2, 3, 4]);
}

/// 子进程退出后两件事必须同时成立：退出看门信号置位、宿主读端读到 EOF。后者证明 Edge 端的
/// 管道句柄没有残留在宿主里——否则浏览器崩溃时读线程会永远挂着。
#[tokio::test]
async fn child_exit_is_observed_on_both_the_handle_and_the_pipe() {
    const EXPECTED_EXIT: u32 = 7;
    let args = ["/C".to_string(), format!("exit {EXPECTED_EXIT}")];
    let spawned = spawn_with_pipes(&cmd_exe(), &args, None).expect("spawn cmd");
    assert_eq!(
        spawned.child.wait_exit(EXIT_GUARD).await,
        Some(EXPECTED_EXIT)
    );
    assert!(*spawned.child.exit_signal().borrow() || !spawned.child.is_running());

    let mut from_child = spawned.from_browser;
    let eof = tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 16];
        from_child.read(&mut buf)
    });
    let read = tokio::time::timeout(EXIT_GUARD, eof)
        .await
        .expect("read must not hang after the child exited")
        .unwrap();
    assert_eq!(read.unwrap(), 0, "expected EOF");
}

#[tokio::test]
async fn kill_terminates_a_running_child() {
    const PING_COUNT: &str = "30";
    let args = ["/C".to_string(), format!("ping -n {PING_COUNT} 127.0.0.1")];
    let spawned = spawn_with_pipes(&cmd_exe(), &args, None).expect("spawn cmd");
    assert!(spawned.child.is_running());
    spawned.child.kill(EXIT_GUARD).await;
    assert!(spawned.child.try_exit_code().is_some());
}
