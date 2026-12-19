//! macOS 版 `spawn_with_pipes` / `EdgeChild`（保护清单 §51）：用 `/bin/sh` 代替浏览器，
//! 验证 fd 3 / 4 管道接通、退出感知、EOF 与 kill。

use super::*;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

const EXIT_GUARD: Duration = Duration::from_secs(10);

fn sh() -> PathBuf {
    PathBuf::from("/bin/sh")
}

fn script(body: &str) -> Vec<String> {
    vec!["-c".to_string(), body.to_string()]
}

/// 浏览器从 fd 3 读到的内容原样写回 fd 4，宿主两端都能用。
#[tokio::test]
async fn pipes_are_wired_to_fd_3_and_4() {
    let spawned = spawn_with_pipes(&sh(), &script("head -c 5 <&3 >&4"), None).expect("spawn sh");
    let SpawnedEdge {
        child,
        mut to_browser,
        mut from_browser,
        ..
    } = spawned;
    to_browser.write_all(b"hello").unwrap();
    drop(to_browser);
    let echoed = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        from_browser.read_to_end(&mut out).map(|_| out)
    });
    let echoed = tokio::time::timeout(EXIT_GUARD, echoed)
        .await
        .expect("echo must not hang")
        .unwrap()
        .unwrap();
    assert_eq!(echoed, b"hello");
    assert_eq!(child.wait_exit(EXIT_GUARD).await, Some(0));
}

/// 子进程退出后：退出信号置位、宿主读端读到 EOF（浏览器端副本没有残留在宿主里）。
#[tokio::test]
async fn child_exit_is_observed_on_both_the_signal_and_the_pipe() {
    const EXPECTED_EXIT: u32 = 7;
    let spawned =
        spawn_with_pipes(&sh(), &script(&format!("exit {EXPECTED_EXIT}")), None).expect("spawn");
    assert_eq!(spawned.child.wait_exit(EXIT_GUARD).await, Some(EXPECTED_EXIT));
    assert!(*spawned.child.exit_signal().borrow());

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

/// 只有 fd 3 / 4 漏给子进程：宿主里故意去掉 CLOEXEC 的 fd 在子进程里也不存在。
#[tokio::test]
async fn host_fds_beyond_4_are_not_inherited() {
    use std::os::fd::AsRawFd;
    let leaky = std::fs::File::open("/dev/null").unwrap();
    let fd = leaky.as_raw_fd();
    assert!(fd >= 5, "test fd {fd} must not collide with stdio / CDP fds");
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        assert_eq!(libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC), 0);
    }
    let body = format!("if (: <&{fd}) 2>/dev/null; then exit 9; fi; (: <&3) && (: >&4) || exit 8; exit 0");
    let spawned = spawn_with_pipes(&sh(), &script(&body), None).expect("spawn");
    assert_eq!(spawned.child.wait_exit(EXIT_GUARD).await, Some(0));
    drop(leaky);
}

#[tokio::test]
async fn kill_terminates_a_running_child() {
    let spawned = spawn_with_pipes(&sh(), &script("sleep 30"), None).expect("spawn sh");
    assert!(spawned.child.is_running());
    spawned.child.kill(EXIT_GUARD).await;
    assert_eq!(
        spawned.child.try_exit_code(),
        Some(128 + libc::SIGKILL as u32)
    );
    // 幂等：再杀一次不报错、不误杀。
    spawned.child.kill(EXIT_GUARD).await;
}
