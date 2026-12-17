//! rg 退出码判定。
//!
//! rg 只要有一个文件读不了（并发会话正在删写沙箱工作树、日志轮转）就返回 2，即使已经有命中；
//! 把这种情况当作整体失败会让检索在多会话并发时频繁 500，所以有输出时按部分结果返回。

use crate::security::error::SecurityError;
use crate::security::redaction::redact_sensitive;

const RG_EXIT_MATCHED: i32 = 0;
const RG_EXIT_NO_MATCH: i32 = 1;
const RG_EXIT_ERROR: i32 = 2;
/// 写进日志的 stderr 摘要上限（字符）。
const STDERR_LOG_MAX_CHARS: usize = 512;
/// 正则解析错误时 rg 会把查询原文写进 stderr，日志里用它替换。
const QUERY_PLACEHOLDER: &str = "<query>";
/// 部分结果末尾附加的说明。
pub(super) const PARTIAL_RESULTS_NOTICE: &str =
    "[部分文件读取失败，结果可能不完整 / some files could not be read; results may be incomplete]";

#[derive(Debug, PartialEq, Eq)]
pub(super) enum RgOutcome {
    Matched { partial: bool },
    NoMatch,
}

fn stderr_digest(stderr: &str, query: &str) -> String {
    let scrubbed = if query.trim().is_empty() {
        stderr.trim().to_string()
    } else {
        stderr.trim().replace(query, QUERY_PLACEHOLDER)
    };
    redact_sensitive(&scrubbed)
        .chars()
        .take(STDERR_LOG_MAX_CHARS)
        .collect()
}

/// 按退出码与 stdout 判定结果；`label` 区分本地与远端，只用于日志与错误文案。
pub(super) fn classify(
    label: &str,
    query: &str,
    code: i32,
    stdout: &str,
    stderr: &str,
) -> Result<RgOutcome, SecurityError> {
    match code {
        RG_EXIT_MATCHED => return Ok(RgOutcome::Matched { partial: false }),
        RG_EXIT_NO_MATCH => return Ok(RgOutcome::NoMatch),
        _ => {}
    }
    let digest = stderr_digest(stderr, query);
    let partial = code == RG_EXIT_ERROR && !stdout.trim().is_empty();
    tracing::warn!(
        target: "security::search",
        exit_code = code,
        partial,
        "{label} ripgrep exited abnormally: {digest}"
    );
    if partial {
        return Ok(RgOutcome::Matched { partial: true });
    }
    Err(SecurityError::SandboxExecution(format!(
        "{label} exited with {code}: {digest}"
    )))
}

/// 部分结果在输出末尾附一行说明。
pub(super) fn with_partial_notice(output: String, partial: bool) -> String {
    if partial {
        format!("{output}\n{PARTIAL_RESULTS_NOTICE}")
    } else {
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LABEL: &str = "ripgrep";
    const QUERY: &str = "needle(";

    #[test]
    fn clean_exit_codes_map_directly() {
        assert_eq!(
            classify(LABEL, QUERY, 0, "a:1:x", "").unwrap(),
            RgOutcome::Matched { partial: false }
        );
        assert_eq!(
            classify(LABEL, QUERY, 1, "", "").unwrap(),
            RgOutcome::NoMatch
        );
    }

    #[test]
    fn exit_two_with_matches_is_a_partial_result() {
        let outcome = classify(LABEL, QUERY, 2, "a:1:x\n", "rg: b.log: Permission denied").unwrap();
        assert_eq!(outcome, RgOutcome::Matched { partial: true });
        let output = with_partial_notice("a:1:x".into(), true);
        assert!(output.ends_with(PARTIAL_RESULTS_NOTICE));
        assert_eq!(with_partial_notice("a".into(), false), "a");
    }

    #[test]
    fn exit_two_without_output_is_still_an_error_without_the_query() {
        let stderr = format!("rg: regex parse error:\n    {QUERY}\n    ^");
        match classify(LABEL, QUERY, 2, "  \n", &stderr) {
            Err(SecurityError::SandboxExecution(message)) => {
                assert!(!message.contains(QUERY));
                assert!(message.contains(QUERY_PLACEHOLDER));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn other_codes_with_output_stay_errors_and_stderr_is_bounded() {
        let long = "e".repeat(STDERR_LOG_MAX_CHARS * 2);
        match classify(LABEL, QUERY, 3, "a:1:x", &long) {
            Err(SecurityError::SandboxExecution(message)) => {
                assert!(message.len() < long.len());
            }
            other => panic!("unexpected {other:?}"),
        }
    }
}
