//! 真实拉起系统 Edge 的冒烟测试（默认 `#[ignore]`，手动运行）：
//!
//! ```text
//! cd src-tauri
//! cargo test --lib edge_cdp_smoke -- --ignored --nocapture
//! ```
//!
//! 覆盖：定位 Edge → headless 启动（管道握手）→ 打开 `data:` 页面 → `get_text` 非空 →
//! `screenshot` 为 PNG → 多标签 → `close_all` 后进程退出。机器上没有 Edge 时直接跳过。
//! 「不开 TCP 端口」本身的系统级断言在 `pipe_smoke_tests.rs`。

use super::backend::EdgeCdpBackend;
use super::locate::locate_edge;
use crate::agent_browser::backend::BrowserBackend;
use crate::agent_browser::dom;
use crate::agent_browser::file_access::deny_all;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// Chromium 开调试端口时写入 profile 根目录的文件；管道模式下不应出现。
const PORT_FILE_NAME: &str = "DevToolsActivePort";
/// 宿主放掉管道后等 Edge 自行退出的上限。
const PIPE_CLOSE_EXIT_BUDGET: Duration = Duration::from_secs(10);

/// 这里只冒烟网页链路，判定器给全部拒绝即可；`file://` 守卫见 `file_guard_smoke_tests.rs`。
fn backend_at(exe: PathBuf, root: PathBuf) -> Arc<EdgeCdpBackend> {
    EdgeCdpBackend::with_file_judge(exe, Arc::new(move || root.clone()), deny_all())
}

/// 在 `root` 下递归找名为 `name` 的文件。
fn find_file_named(root: &Path, name: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file_named(&path, name) {
                return Some(found);
            }
        } else if entry.file_name() == name {
            return Some(path);
        }
    }
    None
}

fn temp_profile_root() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "stabledge-edge-smoke-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default()
    ));
    std::fs::create_dir_all(&dir).expect("create temp profile root");
    dir
}

#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn edge_cdp_smoke() {
    let Some(install) = locate_edge() else {
        eprintln!("edge_cdp_smoke: system Edge not found, skipping");
        return;
    };
    eprintln!(
        "edge_cdp_smoke: using {} (major {:?})",
        install.exe.display(),
        install.major_version
    );
    let root = temp_profile_root();
    let backend = backend_at(install.exe, root.clone());
    let thread = "smoke-thread";

    let page = "data:text/html,<html><head><title>Smoke</title></head>\
                <body><h1 id=\"hello\">hello from edge cdp</h1></body></html>";
    let opened = backend
        .open(thread, page, None)
        .await
        .expect("open data: page");
    assert!(!opened.tab_id.is_empty());
    assert!(!opened.session_restarted);
    assert!(opened.notice.is_none(), "data: page must not trip antibot");

    let raw = backend
        .evaluate(thread, &opened.tab_id, dom::get_text_script("#hello"))
        .await
        .expect("evaluate get_text");
    let text = dom::parse_envelope(&raw).expect("envelope ok");
    assert!(
        text.contains("hello from edge cdp"),
        "unexpected text: {text:?}"
    );

    let png = backend
        .screenshot_png(thread, &opened.tab_id)
        .await
        .expect("screenshot");
    assert!(png.len() > 8, "screenshot too small: {} bytes", png.len());
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n", "not a PNG header");

    // 第二个标签：同进程内 Target.createTarget。
    let second = backend
        .open(thread, "data:text/html,<title>Two</title>second", None)
        .await
        .expect("open second tab");
    assert_ne!(second.tab_id, opened.tab_id);
    backend
        .close_tab(thread, &second.tab_id)
        .await
        .expect("close second tab");

    // 管道模式下 Edge 不开端口，也就不该写端口文件。
    assert_eq!(find_file_named(&root, PORT_FILE_NAME), None);
    backend.close_all(thread).await.expect("close_all");
    let _ = std::fs::remove_dir_all(&root);
}

/// 同一 profile 已有存活实例时的恢复路径。
///
/// 再 spawn 一个进去，它会被 ProcessSingleton 顶回来立刻退出（实测退出码 21）、管道
/// 随之断开。管道模式下占着 profile 的那个实例既连不上也不该去连（旧实现靠端口文件
/// 「认领」它），第二次 launch 必须换到 `.retry` 兄弟目录起一个自己的新实例。
#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn edge_relaunch_on_a_busy_profile_falls_back_to_a_fresh_dir() {
    use super::process::{EdgeMode, EdgeProcess, LaunchedEdge};

    let Some(install) = locate_edge() else {
        eprintln!("edge_relaunch_fallback: system Edge not found, skipping");
        return;
    };
    let root = temp_profile_root();
    let profile = root.join("busy-profile");

    // 连接要一直握在手里：放掉它管道就断了，Edge 会自行退出。
    let LaunchedEdge {
        process: mut first,
        cdp: _first_cdp,
        ..
    } = EdgeProcess::launch(&install.exe, &profile, EdgeMode::Headless)
        .await
        .expect("first launch");
    assert!(first.is_alive());

    let mut second = EdgeProcess::launch(&install.exe, &profile, EdgeMode::Headless)
        .await
        .expect("second launch must fall back to a fresh dir, not fail");
    assert_ne!(second.process.profile_dir, first.profile_dir);
    assert_eq!(
        second.process.profile_dir.parent(),
        first.profile_dir.parent()
    );
    assert_ne!(second.process.pid, first.pid);
    assert!(second.process.is_alive());
    assert!(second
        .cdp
        .send("Browser.getVersion", serde_json::json!({}), None)
        .await
        .is_ok());

    second.process.kill().await;
    assert!(
        first.is_alive(),
        "killing the fallback must not touch the first instance"
    );
    first.kill().await;
    let _ = std::fs::remove_dir_all(&root);
}

/// 反爬回退路径：以屏外真实窗口模式启动，窗口须被藏出任务栏且页面可正常读取。
#[tokio::test]
#[ignore = "launches the real system Edge with a (hidden, offscreen) window; run manually"]
async fn edge_cdp_offscreen_smoke() {
    use super::process::EdgeMode;

    let Some(install) = locate_edge() else {
        eprintln!("edge_cdp_offscreen_smoke: system Edge not found, skipping");
        return;
    };
    let root = temp_profile_root();
    let backend = backend_at(install.exe, root.clone());
    let thread = "smoke-offscreen";

    let session = backend
        .start_session(thread, EdgeMode::WindowedOffscreen)
        .await
        .expect("start offscreen session");
    let (mode, pid) = {
        let guard = session.lock().await;
        (guard.process.mode, guard.process.pid)
    };
    assert_eq!(mode, EdgeMode::WindowedOffscreen);
    // 启动时已藏过一次；这里再扫一遍确认至少能找到该进程的顶层窗口。
    let handled = super::process::hide_windows_of_pid(pid);
    eprintln!("edge_cdp_offscreen_smoke: pid={pid} hidden_windows={handled}");
    assert!(handled >= 1, "expected at least one top-level Edge window");

    // 已有会话时 open 复用同一进程（不会被 Headless 偏好重启）。
    let opened = backend
        .open(
            thread,
            "data:text/html,<title>Off</title><p id=p>offscreen ok</p>",
            None,
        )
        .await
        .expect("open in offscreen session");
    assert!(!opened.session_restarted);
    let raw = backend
        .evaluate(thread, &opened.tab_id, dom::get_text_script("#p"))
        .await
        .expect("evaluate");
    assert!(dom::parse_envelope(&raw).unwrap().contains("offscreen ok"));

    backend.close_all(thread).await.expect("close_all");
    let _ = std::fs::remove_dir_all(&root);
}

/// 管道另一端就是我们拉起的那个进程：CDP 报告的浏览器 PID 必须等于子进程 PID。
/// 不相等说明 Edge 把自己重启到了别处（比如降权重启），Job Object 管不住它。
#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn the_pipe_peer_is_the_process_we_spawned() {
    use super::process::{EdgeMode, EdgeProcess};

    let Some(install) = locate_edge() else {
        eprintln!("pipe_peer smoke: system Edge not found, skipping");
        return;
    };
    let root = temp_profile_root();
    let mut launched = EdgeProcess::launch(&install.exe, &root.join("pid"), EdgeMode::Headless)
        .await
        .expect("launch");
    let info = launched
        .cdp
        .send("SystemInfo.getProcessInfo", serde_json::json!({}), None)
        .await
        .expect("SystemInfo.getProcessInfo");
    let browser_pid = info["processInfo"]
        .as_array()
        .and_then(|all| all.iter().find(|p| p["type"] == "browser"))
        .and_then(|p| p["id"].as_u64());
    assert_eq!(browser_pid, Some(u64::from(launched.process.pid)));

    launched.process.kill().await;
    let _ = std::fs::remove_dir_all(&root);
}

/// 宿主放掉管道（宿主崩溃时内核就是这么做的）后，Edge 必须自己退出。
///
/// 用 `mem::forget` 跳过 `EdgeProcess` 的 Drop：Job 句柄不关、也不 TerminateProcess，
/// 只剩「管道 EOF → Chromium CloseBrowserSoon」这一条机制在起作用。
#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn edge_exits_on_its_own_once_the_pipe_is_closed() {
    use super::process::{EdgeMode, EdgeProcess, LaunchedEdge};

    let Some(install) = locate_edge() else {
        eprintln!("pipe_close smoke: system Edge not found, skipping");
        return;
    };
    let root = temp_profile_root();
    let LaunchedEdge { process, cdp, .. } =
        EdgeProcess::launch(&install.exe, &root.join("orphan"), EdgeMode::Headless)
            .await
            .expect("launch soon-to-be orphan");
    let mut exited = process.exit_signal();
    std::mem::forget(process);
    // 唯一的强引用：drop 后写线程退出、宿主侧写端关闭，Edge 从 fd 3 读到 EOF。
    drop(cdp);

    let gone = tokio::time::timeout(PIPE_CLOSE_EXIT_BUDGET, exited.wait_for(|done| *done)).await;
    assert!(
        matches!(gone, Ok(Ok(_))),
        "Edge must close itself after the CDP pipe is gone"
    );
    let _ = std::fs::remove_dir_all(&root);
}
