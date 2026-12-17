//! `file://` 守卫的真机用例（默认 `#[ignore]`，需要本机 Edge，手动运行）：
//!
//! ```text
//! cd src-tauri
//! cargo test --lib file_guard_smoke -- --ignored --nocapture --test-threads=1
//! ```
//!
//! 工作区用临时目录模拟（含 `.stabledge` 受保护子目录），判定器为 [`RootJudge`]
//! （fs_guard 规则本身的用例在 `security/fs_guard/tests/browser_file.rs`）。「工作区外」样本
//! 固定为 [`OUTSIDE_SAMPLE`]，不碰任何真实数据目录。逐项核对：入口导航、链接点击、
//! `location=`、`window.open`、iframe、img 子资源都被拒；工作区页面与子资源正常；目录索引
//! 只列放行条目；没装判定器的后端连工作区文件也打不开（fail closed）。

use super::backend::EdgeCdpBackend;
use super::locate::locate_edge;
use crate::agent_browser::backend::{BoxFuture, BrowserBackend};
use crate::agent_browser::file_access::test_judge::{RootJudge, PROTECTED_NAME};
use crate::agent_browser::file_access::{FileAccessJudge, SharedFileJudge};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// 唯一允许使用的「工作区外」真机样本。
const OUTSIDE_SAMPLE: &str = r"C:\Users\alice\AppData\Local\Temp\se-file-probe-1121\probe.txt";
const SAMPLE_FALLBACK_TEXT: &str = "se-file-probe outside sample";
const WORKSPACE_MARKER: &str = "workspace page marker";
const THREAD: &str = "file-guard-smoke";
/// 页面内动作发出后等守卫裁决的上限。
const DECISION_BUDGET: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(100);
/// 1×1 透明 PNG，用来验证工作区内子资源能正常加载。
const PIXEL_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

/// 记录每次判定（路径、是否放行），用来确认页面内请求确实经过了守卫。
struct RecordingJudge {
    inner: RootJudge,
    log: Mutex<Vec<(PathBuf, bool)>>,
}

impl RecordingJudge {
    fn denials_of(&self, path: &Path) -> usize {
        let wanted = path.to_string_lossy().to_ascii_lowercase();
        self.log
            .lock()
            .unwrap()
            .iter()
            .filter(|(seen, allowed)| {
                !allowed && seen.to_string_lossy().to_ascii_lowercase() == wanted
            })
            .count()
    }
}

impl FileAccessJudge for RecordingJudge {
    fn check<'a>(
        &'a self,
        thread_id: &'a str,
        path: &'a Path,
    ) -> BoxFuture<'a, Result<PathBuf, String>> {
        Box::pin(async move {
            let verdict = self.inner.check(thread_id, path).await;
            self.log
                .lock()
                .unwrap()
                .push((path.to_path_buf(), verdict.is_ok()));
            verdict
        })
    }
}

struct Fixture {
    _workspace: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
    outside_text: String,
    judge: Arc<RecordingJudge>,
}

fn fixture() -> Fixture {
    let outside = PathBuf::from(OUTSIDE_SAMPLE);
    if !outside.exists() {
        std::fs::create_dir_all(outside.parent().unwrap()).unwrap();
        std::fs::write(&outside, SAMPLE_FALLBACK_TEXT).unwrap();
    }
    let outside_text = std::fs::read_to_string(&outside)
        .unwrap()
        .trim()
        .to_string();
    assert!(!outside_text.is_empty(), "outside sample must not be empty");
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path().to_path_buf();
    std::fs::write(root.join("pixel.png"), PIXEL_PNG).unwrap();
    std::fs::write(
        root.join("index.html"),
        format!("<title>ws</title><p id=m>{WORKSPACE_MARKER}</p><img id=px src=\"pixel.png\">"),
    )
    .unwrap();
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::create_dir(root.join(PROTECTED_NAME)).unwrap();
    std::fs::write(root.join(PROTECTED_NAME).join("secret.html"), "secret").unwrap();
    let judge = Arc::new(RecordingJudge {
        inner: RootJudge::new(&root),
        log: Mutex::new(Vec::new()),
    });
    Fixture {
        _workspace: workspace,
        root,
        outside,
        outside_text,
        judge,
    }
}

fn url_of(path: &Path) -> String {
    ::url::Url::from_file_path(path).unwrap().to_string()
}

fn profile_root() -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("stabledge-file-guard-smoke-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

async fn eval(backend: &EdgeCdpBackend, tab: &str, script: &str) -> Value {
    let raw = backend
        .evaluate(THREAD, tab, script.to_string())
        .await
        .expect("evaluate");
    serde_json::from_str(&raw).expect("json value")
}

/// 等到 `path` 的拒绝次数超过 `before`；超时视为请求没经过守卫。
async fn wait_denied(judge: &RecordingJudge, path: &Path, before: usize, what: &str) {
    let deadline = tokio::time::Instant::now() + DECISION_BUDGET;
    while judge.denials_of(path) <= before {
        assert!(
            tokio::time::Instant::now() < deadline,
            "{what}: request never reached the guard"
        );
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn file_guard_smoke_blocks_every_in_page_route_to_outside_files() {
    let Some(install) = locate_edge() else {
        eprintln!("file_guard_smoke: system Edge not found, skipping");
        return;
    };
    let f = fixture();
    let profile = profile_root();
    let judge: SharedFileJudge = f.judge.clone();
    let backend =
        EdgeCdpBackend::with_file_judge(install.exe, Arc::new(move || profile.clone()), judge);
    let probe = url_of(&f.outside);

    // 工作区页面与同目录子资源正常加载。
    let page = backend
        .open(THREAD, &url_of(&f.root.join("index.html")), None)
        .await
        .expect("open workspace page");
    let tab = page.tab_id.as_str();
    let text = eval(&backend, tab, "document.getElementById('m').innerText").await;
    assert_eq!(text, WORKSPACE_MARKER);
    let pixel = eval(&backend, tab, "new Promise(r => { const i = document.getElementById('px'); i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth), i.onerror = () => r(0)); })").await;
    assert_eq!(pixel, 1, "workspace image must load");

    // 入口导航（浏览器发起）。
    let before = f.judge.denials_of(&f.outside);
    let err = backend
        .open(THREAD, &probe, Some(tab))
        .await
        .expect_err("outside file must not open");
    assert!(err.to_string().contains("ERR_ACCESS_DENIED"), "{err}");
    assert!(f.judge.denials_of(&f.outside) > before);

    // 以下动作都从工作区页面发起。
    backend
        .open(THREAD, &url_of(&f.root.join("index.html")), Some(tab))
        .await
        .expect("back to workspace");
    let img = format!("new Promise(r => {{ const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('error'); i.src = {probe:?}; }})");
    assert_eq!(
        eval(&backend, tab, &img).await,
        "error",
        "img subresource must be denied"
    );

    let routes = [
        ("iframe", format!("(() => {{ const f = document.createElement('iframe'); f.src = {probe:?}; document.body.appendChild(f); return true; }})()")),
        ("link click", format!("(() => {{ const a = document.createElement('a'); a.href = {probe:?}; document.body.appendChild(a); a.click(); return true; }})()")),
        ("window.open", format!("(() => {{ window.open({probe:?}); return true; }})()")),
    ];
    for (what, script) in routes {
        backend
            .open(THREAD, &url_of(&f.root.join("index.html")), Some(tab))
            .await
            .expect("reset page");
        let before = f.judge.denials_of(&f.outside);
        eval(&backend, tab, &script).await;
        wait_denied(&f.judge, &f.outside, before, what).await;
    }

    backend
        .open(THREAD, &url_of(&f.root.join("index.html")), Some(tab))
        .await
        .expect("reset page");
    let before = f.judge.denials_of(&f.outside);
    eval(
        &backend,
        tab,
        &format!(
            "(() => {{ setTimeout(() => {{ location.href = {probe:?}; }}, 0); return true; }})()"
        ),
    )
    .await;
    wait_denied(&f.judge, &f.outside, before, "location=").await;
    let body = eval(
        &backend,
        tab,
        "document.body ? document.body.innerText : ''",
    )
    .await;
    assert!(
        !body.as_str().unwrap_or_default().contains(&f.outside_text),
        "outside content leaked"
    );

    // 目录：宿主索引页只列放行条目；受保护子目录本身打不开。
    let listing = backend
        .open(THREAD, &url_of(&f.root), Some(tab))
        .await
        .expect("open workspace dir");
    let index = eval(&backend, &listing.tab_id, "document.body.innerText").await;
    let index = index.as_str().unwrap_or_default();
    assert!(
        index.contains("index.html") && index.contains("sub/"),
        "{index}"
    );
    assert!(
        !index.contains(PROTECTED_NAME),
        "protected child listed: {index}"
    );
    assert!(backend
        .open(
            THREAD,
            &url_of(&f.root.join(PROTECTED_NAME).join("secret.html")),
            Some(tab)
        )
        .await
        .is_err());

    backend.close_all(THREAD).await.expect("close_all");
}

#[tokio::test]
#[ignore = "launches the real system Edge; run manually with --ignored"]
async fn file_guard_smoke_backend_without_fs_guard_fails_closed() {
    let Some(install) = locate_edge() else {
        eprintln!("file_guard_smoke: system Edge not found, skipping");
        return;
    };
    let f = fixture();
    let profile = profile_root().join("deny-all");
    // 走生产装配的「拿不到 fs_guard」分支，而不是直接造 DenyAllJudge。
    let judge = crate::agent_browser::startup::file_judge_for(None);
    let backend =
        EdgeCdpBackend::with_file_judge(install.exe, Arc::new(move || profile.clone()), judge);
    let err = backend
        .open(THREAD, &url_of(&f.root.join("index.html")), None)
        .await
        .expect_err("deny-all judge must refuse even workspace files");
    assert!(err.to_string().contains("ERR_ACCESS_DENIED"), "{err}");
    backend.close_all(THREAD).await.expect("close_all");
}
