//! 防回退：`src-tauri/src/` 下只有 `security/system_open.rs` 能调用 `open` crate 的打开函数，
//! 任何文件都不得以 cmd 启动进程并带 `start` 参数。
//!
//! `open::that` 一类函数在 Windows 上经 `cmd /c start`：cmd 会展开 `%变量名%`，双引号能跳出
//! 引号让 `&` 变成命令分隔。地址一律走 `security::open_url`，本地路径一律走
//! `security::open_path`。没有存量名单，新增调用点也不得在这里开口子。

use std::path::{Path, PathBuf};

/// 唯一允许直接调用 `open` crate 的文件（相对 `src-tauri/src/`）。
const OPENER_MODULE: &str = "security/system_open.rs";
/// 不参与扫描：本文件与新模块单测的常量和用例里写着被禁的拼法。
const SKIPPED_FILES: [&str; 2] = [
    "security/system_open_guard_tests.rs",
    "security/system_open_tests.rs",
];
const OPEN_CRATE_CALLS: [&str; 9] = [
    "open::that(",
    "open::that_detached(",
    "open::that_in_background(",
    "open::with(",
    "open::with_detached(",
    "open::with_in_background(",
    "open::with_command(",
    "open::commands(",
    "use open::",
];
/// 以 cmd 启动进程的拼法（按小写比较）。
const CMD_LAUNCHES: [&str; 3] = ["new(\"cmd\")", "new(\"cmd.exe\")", "\\cmd.exe\")"];
/// 交给 cmd 的 `start` 参数拼法（按小写比较）。
const START_ARGS: [&str; 5] = [
    "\"start\"",
    "\"/c start",
    "\"/k start",
    "start \"\"",
    "start \\\"\\\"",
];
const COMMENT_PREFIX: &str = "//";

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

fn source_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

fn relative_name(root: &Path, path: &Path) -> String {
    let relative = path.strip_prefix(root).expect("source under root");
    relative.to_string_lossy().replace('\\', "/")
}

/// `src/` 下全部 `.rs`（相对路径, 内容），排除 [`SKIPPED_FILES`]。
fn scanned_sources() -> Vec<(String, String)> {
    let root = source_root();
    let mut files = Vec::new();
    rust_files(&root, &mut files);
    let mut sources = Vec::new();
    for path in files {
        let relative = relative_name(&root, &path);
        if SKIPPED_FILES.contains(&relative.as_str()) {
            continue;
        }
        let source = std::fs::read_to_string(&path).expect("read rust source");
        sources.push((relative, source));
    }
    sources
}

fn code_lines(source: &str) -> impl Iterator<Item = (usize, &str)> {
    source
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim_start().starts_with(COMMENT_PREFIX))
}

fn is_identifier_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn ends_with_identifier(prefix: &str) -> bool {
    let last = prefix.chars().next_back();
    last.is_some_and(is_identifier_char)
}

/// `pattern` 前面不能紧跟标识符字符，免得 `cloud_open::with(` 之类误判成 `open::with(`。
fn has_standalone(line: &str, pattern: &str) -> bool {
    let mut hits = line.match_indices(pattern);
    hits.any(|(at, _)| !ends_with_identifier(&line[..at]))
}

fn calls_open_crate(line: &str) -> bool {
    OPEN_CRATE_CALLS.iter().any(|p| has_standalone(line, p))
}

fn launches_cmd(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    CMD_LAUNCHES.iter().any(|p| lower.contains(p))
}

fn passes_start(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    START_ARGS.iter().any(|p| lower.contains(p))
}

fn offender(relative: &str, index: usize, line: &str) -> String {
    format!("src-tauri/src/{relative}:{}: {}", index + 1, line.trim())
}

#[test]
fn guard_covers_the_whole_source_tree() {
    let sources = scanned_sources();
    let names: Vec<&str> = sources.iter().map(|(name, _)| name.as_str()).collect();
    for expected in [
        "lib.rs",
        OPENER_MODULE,
        "plugin/workspace/external.rs",
        "commands/file_manager/fs_local_ops.rs",
    ] {
        assert!(names.contains(&expected), "guard must scan {expected}");
    }
    for skipped in SKIPPED_FILES {
        assert!(!names.contains(&skipped), "guard must skip {skipped}");
    }
    let opener = sources
        .iter()
        .find(|(name, _)| name == OPENER_MODULE)
        .map(|(_, source)| source.as_str())
        .expect("opener module scanned");
    assert!(
        code_lines(opener).any(|(_, line)| calls_open_crate(line)),
        "{OPENER_MODULE} no longer calls the open crate; update this guard"
    );
}

#[test]
fn only_system_open_calls_the_open_crate() {
    let mut offenders = Vec::new();
    for (relative, source) in scanned_sources() {
        if relative == OPENER_MODULE {
            continue;
        }
        for (index, line) in code_lines(&source) {
            if calls_open_crate(line) {
                offenders.push(offender(&relative, index, line));
            }
        }
    }
    assert!(
        offenders.is_empty(),
        "open urls via security::open_url and local paths via security::open_path:\n{}",
        offenders.join("\n")
    );
}

#[test]
fn no_source_passes_start_to_cmd() {
    let mut offenders = Vec::new();
    for (relative, source) in scanned_sources() {
        if !code_lines(&source).any(|(_, line)| launches_cmd(line)) {
            continue;
        }
        for (index, line) in code_lines(&source) {
            if passes_start(line) {
                offenders.push(offender(&relative, index, line));
            }
        }
    }
    assert!(
        offenders.is_empty(),
        "do not launch `cmd /c start`; use security::open_url / open_path:\n{}",
        offenders.join("\n")
    );
}
