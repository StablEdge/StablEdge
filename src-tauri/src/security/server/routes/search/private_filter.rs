//! 兜底：丢弃落在应用私有目录里的结果行（terminal 日志可读子树除外）。
//!
//! rg 已按排除名单跳过私有目录，这里防的是名单失效的情形（起点含私有名、远端 rg 版本差异、
//! 符号链接等）。判定复用文件通道的只读口径 [`FileSecurityGuard::is_private_for_read`]，
//! 与 read / list 一致；用户终端日志的隐私开关另由 `TerminalLogSearchView` 处理。

use crate::security::fs_guard::FileSecurityGuard;
use regex::Regex;
use std::path::Path;
use std::sync::LazyLock;

/// content 模式里路径之后的 `:<行号>:`（命中行）或 `-<行号>-`（上下文行）。
const LINE_NUMBER_DELIMITER_PATTERN: &str = r"[:-][0-9]+[:-]";

static LINE_NUMBER_DELIMITER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(LINE_NUMBER_DELIMITER_PATTERN).expect("static line-number delimiter regex")
});

/// 结果行的形状：files 模式整行是路径；content 模式是 `<路径>:<行号>:<正文>`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LineShape {
    Path,
    Content,
}

/// 行是否落在私有目录里。
///
/// content 模式下路径与正文之间没有可靠分隔（文件名本身可以含 `-12-`），所以每个
/// `[:-]<数字>[:-]` 之前的前缀都当作候选路径，任一候选在私有目录里就丢。只看前缀、不看
/// 整行：正文里提到 `.stabledge/...` 的源码行不会被误丢。分组分隔行 `--` 没有候选，保留。
pub(super) fn is_private_line(line: &str, shape: LineShape) -> bool {
    match shape {
        LineShape::Path => FileSecurityGuard::is_private_for_read(Path::new(line)),
        LineShape::Content => LINE_NUMBER_DELIMITER
            .find_iter(line)
            .any(|m| FileSecurityGuard::is_private_for_read(Path::new(&line[..m.start()]))),
    }
}

pub(super) fn drop_private_lines(lines: Vec<String>, shape: LineShape) -> Vec<String> {
    lines
        .into_iter()
        .filter(|line| !is_private_line(line, shape))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::constants::LOG_DIR_COMPONENTS;
    use std::path::PathBuf;

    fn under(segments: &[&str]) -> String {
        segments
            .iter()
            .fold(PathBuf::from("ws"), |dir, seg| dir.join(seg))
            .to_string_lossy()
            .into_owned()
    }

    fn log_file() -> String {
        let mut segments = LOG_DIR_COMPONENTS.to_vec();
        segments.push("oneshot-a.txt");
        under(&segments)
    }

    #[test]
    fn path_lines_inside_private_dirs_are_dropped_case_insensitively() {
        for name in [".stabledge", ".STABLEDGE-internal", ".sd", ".Sd-Internal"] {
            let line = under(&[name, "secret.txt"]);
            assert!(is_private_line(&line, LineShape::Path), "{line}");
        }
        assert!(is_private_line(&under(&[".sd"]), LineShape::Path));
        assert!(!is_private_line(&under(&["src", "a.rs"]), LineShape::Path));
        assert!(!is_private_line(
            &under(&["my.stabledge", "a.rs"]),
            LineShape::Path
        ));
    }

    #[test]
    fn terminal_log_subtree_is_kept() {
        assert!(!is_private_line(&log_file(), LineShape::Path));
        let hit = format!("{}:3:FINAL ERROR", log_file());
        assert!(!is_private_line(&hit, LineShape::Content));
    }

    #[test]
    fn content_lines_check_the_path_prefix_only() {
        let secret = format!(
            "{}:12:token",
            under(&[".stabledge", "skill-snapshots", "a.py"])
        );
        let context = format!("{}-11-ctx", under(&[".sd-internal", "a.txt"]));
        let mentions = format!("{}:5:see ws/.stabledge/secret.txt", under(&["src", "a.md"]));
        let dated = format!("{}:1:x", under(&["logs-2024-01", ".stabledge", "a.txt"]));
        assert!(is_private_line(&secret, LineShape::Content));
        assert!(is_private_line(&context, LineShape::Content));
        assert!(!is_private_line(&mentions, LineShape::Content));
        assert!(is_private_line(&dated, LineShape::Content));
        assert!(!is_private_line("--", LineShape::Content));
    }

    #[test]
    fn drop_private_lines_keeps_order_of_the_rest() {
        let keep = format!("{}:1:x", under(&["src", "a.rs"]));
        let drop = format!("{}:1:x", under(&[".stabledge", "b.rs"]));
        let kept = drop_private_lines(
            vec![keep.clone(), drop, "--".to_string()],
            LineShape::Content,
        );
        assert_eq!(kept, vec![keep, "--".to_string()]);
    }
}
