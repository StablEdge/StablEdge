//! 结构约束（方案 C 1c）：桥的非测试代码不碰 tauri 类型。宿主能力一律经 `crate::host`
//! （`app_state` / `try_app_state` / `emit` / `subscribe`）和各命令拆出的 `_inner` 取，
//! 不构造、不传递 `AppHandle` / `State<..>`，也不引 `Manager`。
//!
//! 扫 `src/tui_bridge/**/*.rs`：跳过 `*_tests.rs` / `tests.rs` 文件，以及文件里 `#[cfg(test)]`
//! 标着的条目（`mod x;`、内联 `mod tests { .. }`、测试专用函数）。
//!
//! 第 2 步起没有白名单：最后一处（`spawn` 的 `AppHandle` 形参）已删，桥要能编进不带 `gui` 的
//! 终端宿主 `stabledge-host`，任何一行命中都算违规。

use std::path::{Path, PathBuf};

/// 不许出现的写法。`Manager` 按整词比（`TerminalSessionManager` 之类不算）。
const FORBIDDEN: &[&str] = &["tauri::", "tauri_plugin_", "AppHandle", "State<"];
const FORBIDDEN_WORD: &str = "Manager";

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn has_word(line: &str, word: &str) -> bool {
    line.match_indices(word).any(|(at, _)| {
        let before = line[..at].chars().next_back();
        let after = line[at + word.len()..].chars().next();
        !before.is_some_and(is_ident_char) && !after.is_some_and(is_ident_char)
    })
}

fn is_forbidden(line: &str) -> bool {
    FORBIDDEN.iter().any(|pattern| line.contains(pattern)) || has_word(line, FORBIDDEN_WORD)
}

fn brace_delta(line: &str) -> i64 {
    line.chars().fold(0, |depth, c| match c {
        '{' => depth + 1,
        '}' => depth - 1,
        _ => depth,
    })
}

/// 去掉 `#[cfg(test)]` 条目后命中禁用写法的行：(行号从 1 起, 去掉首尾空白的行)。
fn offending_lines(source: &str) -> Vec<(usize, String)> {
    let lines: Vec<&str> = source.lines().collect();
    let mut found = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index].trim();
        if line == "#[cfg(test)]" {
            index += 1;
            // 跳过同一条目上的其余属性（`#[path = ..]` 等）。
            while index < lines.len() && lines[index].trim_start().starts_with("#[") {
                index += 1;
            }
            let mut depth = 0;
            while index < lines.len() {
                let item = lines[index];
                depth += brace_delta(item);
                index += 1;
                if depth <= 0 && (item.trim_end().ends_with(';') || item.trim_end().ends_with('}'))
                {
                    break;
                }
            }
            continue;
        }
        if is_forbidden(line) {
            found.push((index + 1, line.to_owned()));
        }
        index += 1;
    }
    found
}

fn is_test_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    name == "tests.rs" || name.ends_with("_tests.rs")
}

fn collect_sources(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir).expect("read tui_bridge dir");
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_sources(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") && !is_test_file(&path) {
            out.push(path);
        }
    }
}

fn bridge_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src")
        .join("tui_bridge")
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

#[test]
fn bridge_code_does_not_touch_tauri_types() {
    let root = bridge_root();
    let mut sources = Vec::new();
    collect_sources(&root, &mut sources);
    assert!(sources.len() > 10, "tui_bridge sources not found");
    let mut violations = Vec::new();
    for path in &sources {
        let file = relative(&root, path);
        let source = std::fs::read_to_string(path).expect("read bridge source");
        for (line_no, line) in offending_lines(&source) {
            violations.push(format!("{file}:{line_no}: {line}"));
        }
    }
    assert!(
        violations.is_empty(),
        "tui_bridge 的非测试代码不得出现 tauri 类型（改走 crate::host 与 _inner），没有白名单：\n{}",
        violations.join("\n")
    );
}

#[test]
fn scanner_flags_tauri_types_and_skips_cfg_test_items() {
    let source = "\
use tauri::AppHandle;
fn ok(manager: &TerminalSessionManager) {}
fn bad(state: State<'_, AppState>) {}
use tauri::Manager as _;
#[cfg(test)]
#[path = \"x_tests.rs\"]
mod tests;
#[cfg(test)]
mod inline {
    use tauri::AppHandle;
    fn helper() {
        let _ = 1;
    }
}
#[cfg(test)]
pub(super) fn only_in_tests(app: &AppHandle) -> bool {
    true
}
fn after() { let _: Option<Manager> = None; }
";
    let lines: Vec<usize> = offending_lines(source)
        .into_iter()
        .map(|(line, _)| line)
        .collect();
    assert_eq!(lines, vec![1, 3, 4, 19]);
}

#[test]
fn test_files_are_not_scanned() {
    assert!(is_test_file(Path::new("focus/gate_tests.rs")));
    assert!(is_test_file(Path::new("tests.rs")));
    assert!(!is_test_file(Path::new("turn.rs")));
}
