//! 远端规则文件的一次性 `find` 定位（方案 A）。
//!
//! 逐目录 SFTP 扫描在大工作区里要上万次往返；这里改为一次 exec 让远端 `find`
//! 列出候选规则文件，再只对命中的目录做规则读取。剪枝口径与逐目录扫描一致：
//! `list_dir` 静默隐藏的条目直接跳过，[`IGNORED_DIRECTORIES`] 跳过并记为索引不完整。
//! 任何异常（非 POSIX 远端、退出码非零、超时、输出截断或无法解析）都返回
//! [`FindOutcome::Fallback`]，由调用方回退到逐目录扫描。

use super::index::{ignored_directory, IGNORED_DIRECTORIES};
use crate::remote::connection::RemoteSession;
use crate::remote::constants::{EXEC_OUTPUT_MAX_BYTES, HIDDEN_LOCK_FILE_PREFIX, HIDDEN_VCS_DIR};
use crate::remote::exec::{quote_posix, run, ExecOutput, REMOTE_OS_UNKNOWN};
use crate::remote::sftp::is_hidden_system_entry;
use crate::remote::RemoteError;
use crate::security::rule_proposal::constants::FORMAL_FILE_NAMES;
use crate::security::rule_proposal::names::formal_rank;
use crate::storage::db::constants::SYSTEM_HIDDEN_ENTRIES;
use std::collections::BTreeSet;
use std::time::Duration;
use tokio::time::Instant;

/// find 单次执行上限；与整体索引预算取较早者，给回退扫描留出余量。
pub(super) const REMOTE_FIND_TIMEOUT: Duration = Duration::from_secs(4);

const FIND_PROGRAM: &str = "find";
const FIND_MIN_DEPTH: &str = "-mindepth 1";
const FIND_OPEN_GROUP: &str = r"\(";
const FIND_CLOSE_GROUP: &str = r"\)";
const FIND_OR: &str = "-o";
const FIND_TYPE_DIRECTORY: &str = "-type d";
const FIND_NAME: &str = "-name";
const FIND_INAME: &str = "-iname";
const FIND_PRUNE: &str = "-prune";
const FIND_PRINT0: &str = "-print0";
const FIND_GLOB_ANY: &str = "*";
const FIND_RECORD_SEPARATOR: char = '\0';
const REMOTE_PATH_SEPARATOR: char = '/';
const REMOTE_ROOT: &str = "/";
const PARENT_SEGMENT: &str = "..";
const CURRENT_SEGMENT: &str = ".";

/// find 结果：含候选规则文件的目录（按作用域段去重排序），以及是否剪掉了忽略目录。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct FindListing {
    pub(super) rule_scopes: BTreeSet<Vec<String>>,
    pub(super) pruned_ignored: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FallbackReason {
    UnsupportedRemote,
    RelativeRoot,
    ExecFailed,
    Timeout,
    NonZeroExit,
    OutputTruncated,
    Unparsable,
}

impl FallbackReason {
    pub(super) fn as_str(&self) -> &'static str {
        match self {
            Self::UnsupportedRemote => "unsupported_remote",
            Self::RelativeRoot => "relative_root",
            Self::ExecFailed => "exec_failed",
            Self::Timeout => "timeout",
            Self::NonZeroExit => "non_zero_exit",
            Self::OutputTruncated => "output_truncated",
            Self::Unparsable => "unparsable",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FindOutcome {
    Listing(FindListing),
    Fallback(FallbackReason),
}

fn name_group(predicate: &str, names: impl Iterator<Item = String>) -> String {
    let alternatives = names
        .map(|name| format!("{predicate} {}", quote_posix(&name)))
        .collect::<Vec<_>>()
        .join(&format!(" {FIND_OR} "));
    format!("{FIND_OPEN_GROUP} {alternatives} {FIND_CLOSE_GROUP}")
}

/// 组装远端 find 命令；`root` 必须是已规范化（无尾部 `/`）的绝对路径。
///
/// 所有路径与名称都经 [`quote_posix`] 单引号转义，分组括号转义为 `\(`，
/// 因此根路径里的空格、引号、`$`、`;` 等都不会被远端 shell 解释。
pub(super) fn build_find_command(root: &str) -> String {
    let hidden = SYSTEM_HIDDEN_ENTRIES
        .iter()
        .map(|name| name.to_string())
        .chain([
            HIDDEN_VCS_DIR.to_string(),
            format!("{HIDDEN_LOCK_FILE_PREFIX}{FIND_GLOB_ANY}"),
        ]);
    let ignored = IGNORED_DIRECTORIES.iter().map(|name| name.to_string());
    let candidates = FORMAL_FILE_NAMES.iter().map(|name| name.to_string());
    format!(
        "{FIND_PROGRAM} {root} {FIND_MIN_DEPTH} \
         {FIND_OPEN_GROUP} {FIND_TYPE_DIRECTORY} {hidden} {FIND_PRUNE} {FIND_CLOSE_GROUP} {FIND_OR} \
         {FIND_OPEN_GROUP} {FIND_TYPE_DIRECTORY} {ignored} {FIND_PRUNE} {FIND_PRINT0} {FIND_CLOSE_GROUP} {FIND_OR} \
         {FIND_OPEN_GROUP} {candidates} {FIND_PRINT0} {FIND_CLOSE_GROUP}",
        root = quote_posix(root),
        hidden = name_group(FIND_NAME, hidden),
        ignored = name_group(FIND_INAME, ignored),
        // 规则文件名大小写不敏感，与逐目录扫描一致。
        candidates = name_group(FIND_INAME, candidates),
    )
}

/// 解析 `-print0` 输出。任何不在根下、含 `..`/空段、或既非候选规则文件
/// 也非忽略目录的记录都视为无法解析，由调用方回退。
pub(super) fn parse_find_output(root: &str, stdout: &[u8]) -> Option<FindListing> {
    let text = std::str::from_utf8(stdout).ok()?;
    let prefix = if root == REMOTE_ROOT {
        REMOTE_ROOT.to_string()
    } else {
        format!("{root}{REMOTE_PATH_SEPARATOR}")
    };
    let mut listing = FindListing {
        rule_scopes: BTreeSet::new(),
        pruned_ignored: false,
    };
    let mut records = text.split(FIND_RECORD_SEPARATOR).collect::<Vec<_>>();
    if !records.pop()?.is_empty() {
        return None;
    }
    for record in records {
        let relative = record.strip_prefix(&prefix)?;
        let segments = relative
            .split(REMOTE_PATH_SEPARATOR)
            .map(str::to_string)
            .collect::<Vec<_>>();
        if segments.iter().any(|segment| {
            segment.is_empty() || segment == PARENT_SEGMENT || segment == CURRENT_SEGMENT
        }) {
            return None;
        }
        let (name, scope) = segments.split_last()?;
        if scope
            .iter()
            .any(|segment| is_hidden_system_entry(segment) || ignored_directory(segment))
        {
            return None;
        }
        if formal_rank(name).is_some() {
            listing.rule_scopes.insert(scope.to_vec());
        } else if ignored_directory(name) && !is_hidden_system_entry(name) {
            listing.pruned_ignored = true;
        } else {
            return None;
        }
    }
    Some(listing)
}

/// 把一次 exec 的结果（`None` 表示超时）映射为 find 结果或回退原因。
pub(super) fn interpret_find_result(
    root: &str,
    result: Option<Result<ExecOutput, RemoteError>>,
) -> FindOutcome {
    let output = match result {
        None => return FindOutcome::Fallback(FallbackReason::Timeout),
        Some(Err(_)) => return FindOutcome::Fallback(FallbackReason::ExecFailed),
        Some(Ok(output)) => output,
    };
    if output.exit_code != 0 {
        return FindOutcome::Fallback(FallbackReason::NonZeroExit);
    }
    if output.stdout.len() >= EXEC_OUTPUT_MAX_BYTES {
        return FindOutcome::Fallback(FallbackReason::OutputTruncated);
    }
    match parse_find_output(root, &output.stdout) {
        Some(listing) => FindOutcome::Listing(listing),
        None => FindOutcome::Fallback(FallbackReason::Unparsable),
    }
}

/// 在远端执行 find；`deadline` 为整体索引预算，find 自身另受 [`REMOTE_FIND_TIMEOUT`] 约束。
pub(super) async fn find_rule_scopes(
    session: &RemoteSession,
    root: &str,
    deadline: Instant,
) -> FindOutcome {
    if !root.starts_with(REMOTE_PATH_SEPARATOR) {
        return FindOutcome::Fallback(FallbackReason::RelativeRoot);
    }
    if session.remote_os().await == REMOTE_OS_UNKNOWN {
        return FindOutcome::Fallback(FallbackReason::UnsupportedRemote);
    }
    let find_deadline = deadline.min(Instant::now() + REMOTE_FIND_TIMEOUT);
    let command = build_find_command(root);
    let result = tokio::time::timeout_at(find_deadline, run(session, &command))
        .await
        .ok();
    interpret_find_result(root, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = "/srv/proj";

    fn output(exit_code: i32, stdout: &[u8]) -> ExecOutput {
        ExecOutput {
            stdout: stdout.to_vec(),
            stderr: Vec::new(),
            exit_code,
        }
    }

    fn scopes(items: &[&[&str]]) -> BTreeSet<Vec<String>> {
        items
            .iter()
            .map(|scope| scope.iter().map(|segment| segment.to_string()).collect())
            .collect()
    }

    #[test]
    fn find_command_quotes_root_with_spaces_quotes_and_shell_metacharacters() {
        let command = build_find_command("/srv/it's my proj");
        assert!(command.starts_with(r"find '/srv/it'\''s my proj' -mindepth 1 "));
        let hostile = build_find_command("/srv/a;rm -rf ~ $(id) `x`");
        assert!(hostile.starts_with("find '/srv/a;rm -rf ~ $(id) `x`' -mindepth 1 "));
    }

    #[test]
    fn find_command_prunes_hidden_and_ignored_and_matches_every_candidate() {
        let command = build_find_command(ROOT);
        assert!(command.contains("-name '.git'"));
        assert!(command.contains("-name '~$*'"));
        for name in SYSTEM_HIDDEN_ENTRIES {
            assert!(command.contains(&format!("-name '{name}'")));
        }
        for name in IGNORED_DIRECTORIES {
            assert!(command.contains(&format!("-iname '{name}'")));
        }
        for name in FORMAL_FILE_NAMES {
            assert!(command.contains(&format!("-iname '{name}'")));
        }
        assert!(!command.contains("AGENT.md"));
        assert!(command.contains(r"\( -type d \( -name"));
        assert!(command.ends_with(r"-print0 \)"));
    }

    #[test]
    fn parse_matches_directory_scan_semantics_for_nested_rules_and_ignored_dirs() {
        // 与 index.rs 中 local_index 测试相同的目录树：根、services/api、services/web 有规则，
        // node_modules 被剪枝 → 索引不完整。
        let stdout = b"/srv/proj/AGENTS.md\0/srv/proj/services/api/AGENTS.md\0\
/srv/proj/services/web/AGENTS.override.md\0/srv/proj/services/web/AGENTS.md\0\
/srv/proj/node_modules\0";
        let listing = parse_find_output(ROOT, stdout).unwrap();
        assert_eq!(
            listing.rule_scopes,
            scopes(&[&[], &["services", "api"], &["services", "web"]])
        );
        assert!(listing.pruned_ignored);
    }

    #[test]
    fn parse_accepts_empty_output_and_filesystem_root() {
        let empty = parse_find_output(ROOT, b"").unwrap();
        assert!(empty.rule_scopes.is_empty());
        assert!(!empty.pruned_ignored);
        let root = parse_find_output("/", b"/a b/AGENTS.md\0/Build\0").unwrap();
        assert_eq!(root.rule_scopes, scopes(&[&["a b"]]));
        assert!(root.pruned_ignored);
        let lower = parse_find_output(ROOT, b"/srv/proj/docs/agents.md\0").unwrap();
        assert_eq!(lower.rule_scopes, scopes(&[&["docs"]]));
    }

    #[test]
    fn parse_rejects_records_that_do_not_match_scan_semantics() {
        for stdout in [
            &b"/other/AGENTS.md\0"[..],
            b"/srv/proj/../AGENTS.md\0",
            b"/srv/proj//AGENTS.md\0",
            b"/srv/proj/readme.md\0",
            b"/srv/proj/docs/agent.md\0",
            b"/srv/proj/AGENTS.md",
            b"/srv/proj/node_modules/pkg/AGENTS.md\0",
            b"/srv/proj/.git/AGENTS.md\0",
            b"/srv/proj/\xff/AGENTS.md\0",
        ] {
            assert_eq!(parse_find_output(ROOT, stdout), None);
        }
    }

    #[test]
    fn interpret_falls_back_on_timeout_exec_error_exit_truncation_and_garbage() {
        let fallback = |result| match interpret_find_result(ROOT, result) {
            FindOutcome::Fallback(reason) => reason,
            FindOutcome::Listing(_) => panic!("expected fallback"),
        };
        assert_eq!(fallback(None), FallbackReason::Timeout);
        assert_eq!(
            fallback(Some(Err(RemoteError::new("SSH_DISCONNECTED", "gone")))),
            FallbackReason::ExecFailed
        );
        assert_eq!(
            fallback(Some(Ok(output(1, b"/srv/proj/AGENTS.md\0")))),
            FallbackReason::NonZeroExit
        );
        assert_eq!(
            fallback(Some(Ok(output(0, &vec![b'a'; EXEC_OUTPUT_MAX_BYTES])))),
            FallbackReason::OutputTruncated
        );
        assert_eq!(
            fallback(Some(Ok(output(0, b"garbage")))),
            FallbackReason::Unparsable
        );
    }

    #[test]
    fn interpret_returns_listing_for_clean_output() {
        match interpret_find_result(ROOT, Some(Ok(output(0, b"/srv/proj/a/AGENTS.md\0")))) {
            FindOutcome::Listing(listing) => {
                assert_eq!(listing.rule_scopes, scopes(&[&["a"]]));
                assert!(!listing.pruned_ignored);
            }
            FindOutcome::Fallback(reason) => panic!("unexpected fallback {}", reason.as_str()),
        }
    }
}
