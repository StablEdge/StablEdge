//! rg 输出的后处理：files 模式按 query 过滤、丢弃受保护产品目录与私有目录内的行、脱敏并截断。

use super::super::super::SecurityState;
use super::constants::TRUNCATED_COUNT_UNIT;
use super::private_filter::{drop_private_lines, LineShape};
use super::{SearchRequest, MAX_OUTPUT_CHARS, NO_MATCHES};
use crate::security::error::SecurityError;
use crate::security::redaction::redact_sensitive;
use regex::Regex;

/// 行数截断提示的前缀，后面带「显示 / 总行数」。前端 `SEARCH_OUTPUT_TRUNCATED_MARKERS`
/// 按前缀识别，`searchOutputParity.test.ts` 读本文件锁定原文。
const TRUNCATED_MORE_MATCHES: &str = "... truncated more matches";

fn redact_and_bound(input: &str) -> (String, bool) {
    let redacted = redact_sensitive(input);
    if redacted.chars().count() <= MAX_OUTPUT_CHARS {
        return (redacted, false);
    }
    let mut out = redacted.chars().take(MAX_OUTPUT_CHARS).collect::<String>();
    out.push_str("\n... [output truncated]");
    (out, true)
}

pub(super) fn truncate_lines(lines: Vec<String>, limit: usize) -> (String, bool) {
    if lines.is_empty() {
        return (NO_MATCHES.to_string(), false);
    }
    let total = lines.len();
    let truncated = total > limit;
    let mut selected = lines.into_iter().take(limit).collect::<Vec<_>>();
    if truncated {
        // 总数按输出行计（content 模式含上下文行与 `--` 分组行），不是命中条数。
        selected.push(format!(
            "{TRUNCATED_MORE_MATCHES} ({limit}/{total} {TRUNCATED_COUNT_UNIT})"
        ));
    }
    let (output, output_truncated) = redact_and_bound(&selected.join("\n"));
    (output, truncated || output_truncated)
}

/// content 模式的非空输出行。
pub(super) fn content_lines(stdout: &str) -> Vec<String> {
    stdout
        .lines()
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect()
}

/// 丢弃 ripgrep 输出里落在受保护产品目录内、以及私有目录内（见 `private_filter`）的行。
///
/// `validate_path` 只校验用户传入的检索**起点**，所以对 `D:\` 这类父目录检索
/// 时，被保护子树里的文件路径与命中内容会照样被 rg 列出来——文件通道拦得住、
/// 检索通道拦不住，边界口径不一致。这里按同一套 `product_scope` 判定过滤输出。
///
/// rg 在 `--with-filename --line-number` 下每行形如 `<绝对路径>:<行号>:<正文>`
/// （上下文行用 `-` 分隔），files 模式下每行就是绝对路径；两种形状都以绝对
/// 路径开头，因此按 `blocked_roots` 做前缀判定即可，无需解析分隔符。分组
/// 分隔行 `--` 不以路径开头，原样保留。
pub(super) fn drop_protected_lines(
    lines: Vec<String>,
    blocked_roots: &[String],
    shape: LineShape,
) -> Vec<String> {
    let lines = if blocked_roots.is_empty() {
        lines
    } else {
        lines
            .into_iter()
            .filter(|line| {
                let probe = line.to_lowercase().replace('/', "\\");
                !blocked_roots
                    .iter()
                    .any(|root| starts_with_path_segment(&probe, root))
            })
            .collect()
    };
    drop_private_lines(lines, shape)
}

/// `probe` 是否以 `root` 这个**完整路径段**开头。
///
/// 必须卡住段边界，否则受保护根 `d:\repo` 会把无辜的兄弟目录
/// `d:\repo-extra\...` 一起吞掉。
fn starts_with_path_segment(probe: &str, root: &str) -> bool {
    let root = root.trim_end_matches('\\');
    match probe.strip_prefix(root) {
        None => false,
        Some(rest) => rest.is_empty() || rest.starts_with('\\'),
    }
}

/// 当前生效的受保护根，转成与 rg 输出同口径（小写 + 反斜杠 + 去 `\\?\`）的
/// 前缀串。
pub(super) async fn blocked_root_keys(state: &SecurityState) -> Vec<String> {
    let guard = state.fs_guard.read().await;
    guard
        .product_blocked()
        .iter()
        .map(|root| {
            crate::security::path_norm::strip_unc_prefix(root)
                .to_string_lossy()
                .to_lowercase()
                .replace('/', "\\")
        })
        .collect()
}

pub(super) fn filter_file_matches(
    req: &SearchRequest,
    stdout: &str,
    limit: usize,
    blocked_roots: &[String],
) -> Result<(String, bool), SecurityError> {
    let case_sensitive = req.case_sensitive.unwrap_or(false);
    let matcher = if req.regex.unwrap_or(false) {
        let pattern = if case_sensitive {
            req.query.clone()
        } else {
            format!("(?i){}", req.query)
        };
        Some(
            Regex::new(&pattern)
                .map_err(|e| SecurityError::Validation(format!("Invalid regex: {e}")))?,
        )
    } else {
        None
    };
    let needle = if case_sensitive {
        req.query.clone()
    } else {
        req.query.to_lowercase()
    };
    let matches = stdout
        .lines()
        .filter(|line| {
            if let Some(re) = &matcher {
                re.is_match(line)
            } else if case_sensitive {
                line.contains(&needle)
            } else {
                line.to_lowercase().contains(&needle)
            }
        })
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    Ok(truncate_lines(
        drop_protected_lines(matches, blocked_roots, LineShape::Path),
        limit,
    ))
}

#[cfg(test)]
mod tests {
    use super::super::tests::req;
    use super::*;

    #[test]
    fn file_mode_filters_by_query() {
        let request = req("download");
        let (out, truncated) =
            filter_file_matches(&request, "src/main.rs\ndownload.html\n", 50, &[]).unwrap();

        assert_eq!(out, "download.html");
        assert!(!truncated);
    }

    /// 对父目录检索时，受保护子树里的命中必须从 files 模式结果里消失——
    /// 否则文件通道拦得住、检索通道拦不住，边界形同虚设。
    #[test]
    fn file_mode_hides_paths_inside_protected_roots() {
        let request = req("plugin");
        let blocked = vec!["d:\\repo".to_string()];
        let stdout = "D:\\repo\\plugin\\a.js\nD:\\work\\plugin\\b.js\n";

        let (out, _) = filter_file_matches(&request, stdout, 50, &blocked).unwrap();

        assert_eq!(out, "D:\\work\\plugin\\b.js");
    }

    /// content 模式的 `<路径>:<行号>:<正文>` 同样要按路径前缀过滤，
    /// 分组分隔行 `--` 不以路径开头，原样保留。
    #[test]
    fn content_mode_hides_matches_inside_protected_roots() {
        let blocked = vec!["d:\\repo".to_string()];
        let lines = vec![
            "D:\\repo\\src\\secret.rs:12:token".to_string(),
            "--".to_string(),
            "D:\\work\\src\\ok.rs:3:token".to_string(),
        ];

        let kept = drop_protected_lines(lines, &blocked, LineShape::Content);

        assert_eq!(kept, vec!["--", "D:\\work\\src\\ok.rs:3:token"]);
    }

    /// 兄弟目录共享字符串前缀时不得被误伤。
    #[test]
    fn protected_prefix_does_not_swallow_sibling_directories() {
        let blocked = vec!["d:\\repo".to_string()];
        let lines = vec!["D:\\repo-extra\\a.rs:1:x".to_string()];

        assert_eq!(
            drop_protected_lines(lines.clone(), &blocked, LineShape::Content),
            lines
        );
    }

    #[test]
    fn truncate_lines_marks_line_limit_truncation() {
        let (out, truncated) = truncate_lines(vec!["a".into(), "b".into()], 1);

        assert!(out.contains("truncated"));
        assert!(truncated);
        let marker = out.lines().last().unwrap();
        assert!(marker.starts_with(TRUNCATED_MORE_MATCHES));
        assert!(marker.contains("1/2"));
    }

    /// 没有受保护根时也要兜底丢私有目录里的行（files 与 content 两种形状）。
    #[test]
    fn private_dir_lines_are_dropped_without_blocked_roots() {
        let request = req("a");
        let stdout = "ws/.stabledge/a.txt\nws/src/a.rs\n";
        let (out, _) = filter_file_matches(&request, stdout, 50, &[]).unwrap();
        assert_eq!(out, "ws/src/a.rs");

        let lines = vec![
            "ws/.sd-internal/a.txt:1:a".to_string(),
            "ws/a.rs:1:a".to_string(),
        ];
        assert_eq!(
            drop_protected_lines(lines, &[], LineShape::Content),
            vec!["ws/a.rs:1:a"]
        );
    }

    #[test]
    fn content_lines_skip_empty_lines() {
        assert_eq!(content_lines("a\n\nb\n"), vec!["a", "b"]);
    }
}
