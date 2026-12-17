//! 锁值：`src-tauri/src/` 全域不得以 `WebviewWindow` 注入命令参数，也不得按 label 取 `WebviewWindow`。
//!
//! 浏览器标签经 `Window::add_child` 挂进主窗口后，Tauri 的 `is_webview_window()` 变成 false：
//! `WebviewWindow` 注入直接报 "current webview is not a WebviewWindow"，`get_webview_window` /
//! `webview_windows()` 则静默漏掉主窗口（岛、跨对话来信、切身份、托盘恢复都会失效）。
//! Windows 上 `tauri::test::mock_builder` 跑不起来（见 `app_lifecycle::setup` 的测试），
//! 只能在源码层面兜住回归。放在 `window_form` 下是因为这一类问题最早在岛上暴露。
//! 扫描全域而非只扫 `commands/`：`channel/`、`mobile/`、`sync/`、`plugin_studio/` 也注册命令，
//! `app_lifecycle/`、`plugin/` 也按 label 取窗口。

use std::path::{Path, PathBuf};

/// 命令参数按值注入 `WebviewWindow`（辅助函数收 `&WebviewWindow` 不在此列）。
const FORBIDDEN_INJECTIONS: [&str; 4] = [
    ": WebviewWindow,",
    ": WebviewWindow)",
    ": tauri::WebviewWindow,",
    ": tauri::WebviewWindow)",
];
/// 按 label 取窗口 / 枚举窗口时会漏掉挂着子 webview 的主窗口。
const FORBIDDEN_LOOKUPS: [&str; 2] = ["get_webview_window(", "webview_windows()"];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir).expect("read source dir");
    for entry in entries {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn code_lines(source: &str) -> impl Iterator<Item = (usize, &str)> {
    source
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim_start().starts_with("//"))
}

fn source_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// `src/` 下全部 `.rs`，排除门禁文件自身（它的常量里写着被禁的模式）。
fn scanned_files() -> Vec<PathBuf> {
    let this_file = Path::new(file!())
        .file_name()
        .expect("guard file name")
        .to_owned();
    let mut files = Vec::new();
    rust_files(&source_root(), &mut files);
    files.retain(|path| path.file_name() != Some(this_file.as_os_str()));
    files
}

#[test]
fn guard_scans_beyond_commands_dir() {
    let root = source_root();
    let files = scanned_files();
    for expected in [
        "app_lifecycle/setup.rs",
        "app_lifecycle/run_events.rs",
        "lib.rs",
    ] {
        let path = root.join(expected);
        assert!(files.contains(&path), "guard must scan {}", path.display());
    }
}

#[test]
fn commands_never_resolve_main_window_as_webview_window() {
    let files = scanned_files();
    assert!(!files.is_empty(), "no rust sources found");
    let mut offenders = Vec::new();
    for path in files {
        let source = std::fs::read_to_string(&path).expect("read rust source");
        for (index, line) in code_lines(&source) {
            let hit = FORBIDDEN_INJECTIONS
                .iter()
                .chain(FORBIDDEN_LOOKUPS.iter())
                .any(|pattern| line.contains(pattern));
            if hit {
                offenders.push(format!("{}:{}: {}", path.display(), index + 1, line.trim()));
            }
        }
    }
    assert!(
        offenders.is_empty(),
        "use tauri::Window / get_window / windows() instead:\n{}",
        offenders.join("\n")
    );
}
