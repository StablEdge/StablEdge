//! terminal 日志子树（`.stabledge/.cache/terminal_log/`）的读取策略。
//!
//! 只读放行见 [`FileSecurityGuard::path_has_private_data_component_for_read`]；这里补两件事：
//! - **归属可见性**：用户可在设置里关闭「允许 Agent 读取我的终端日志」，关闭后只有 Agent
//!   自己命令的日志可见（`oneshot-*.txt`，或首行标明 `owner=agent` 的 session 日志）。
//! - **读出脱敏**：日志是原始终端输出，可能带 token / 密钥，经 read 回流模型前过
//!   [`redact_sensitive`]（search 的输出本就统一脱敏）。

use super::*;
use crate::security::redaction::redact_sensitive;
use crate::terminal::constants::{
    ONESHOT_LOG_PREFIX, SESSION_LOG_HEADER_MAX_BYTES, SESSION_LOG_HEADER_PREFIX,
    SESSION_LOG_OWNER_AGENT,
};

/// 读到被用户隐藏的终端日志时的错误码前缀（登记见 `docs/error-codes.md`）。
pub const ERROR_TERMINAL_LOG_HIDDEN: &str = "TERMINAL_LOG_HIDDEN";
/// oneshot 日志文件名里前缀与调用 id 之间的分隔符（与 `oneshot_log.rs` 的命名一致）。
const ONESHOT_LOG_NAME_SEPARATOR: &str = "-";
/// rg 输出里文件路径之后的分隔符：`:` 跟匹配行，`-` 跟上下文行。
const RG_PATH_DELIMITERS: &[char] = &[':', '-'];

/// 从 guard 取出的日志读取策略；只含配置快照，做文件 IO 时不必持有 guard 锁。
#[derive(Debug, Clone, Copy)]
pub struct TerminalLogPolicy {
    reads_user_logs: bool,
}

impl FileSecurityGuard {
    pub fn terminal_log_policy(&self) -> TerminalLogPolicy {
        TerminalLogPolicy {
            reads_user_logs: self.agent_reads_user_terminal_logs,
        }
    }
}

impl TerminalLogPolicy {
    /// 路径对 Agent 是否可见。日志子树之外、目录本身一律可见；开关关闭时日志文件
    /// 只有 Agent 自己的可见，判不出归属（无首行、读失败）按用户日志处理。
    pub async fn is_visible(self, path: &Path) -> bool {
        if self.reads_user_logs || !FileSecurityGuard::is_agent_readable_log_path(path) {
            return true;
        }
        if tokio::fs::metadata(path)
            .await
            .map(|meta| meta.is_dir())
            .unwrap_or(false)
        {
            return true;
        }
        is_agent_owned_log(path).await
    }

    pub async fn ensure_visible(
        self,
        resolved: &Path,
        original: &str,
    ) -> Result<(), SecurityError> {
        if self.is_visible(resolved).await {
            return Ok(());
        }
        Err(SecurityError::PathTraversal(format!(
            "{ERROR_TERMINAL_LOG_HIDDEN}: {original} 是用户终端的日志，用户已在设置中关闭「允许 Agent \
             读取我的终端日志」；只能读 Agent 自己命令的日志（oneshot-*.txt，或首行带 owner=agent）"
        )))
    }

    /// 在日志子树内检索时的输出过滤视图；开关开启或 `resolved` 不在日志子树内时
    /// 返回 `None`。
    /// `printed_root` 是传给 rg 的路径参数原文，rg 输出的文件路径以它开头。
    pub async fn search_view(
        self,
        resolved: &Path,
        printed_root: &str,
    ) -> Option<TerminalLogSearchView> {
        if self.reads_user_logs || !FileSecurityGuard::is_agent_readable_log_path(resolved) {
            return None;
        }
        let hidden = self.hidden_files(resolved, printed_root).await;
        Some(TerminalLogSearchView { hidden })
    }

    async fn hidden_files(self, root: &Path, printed_root: &str) -> Vec<String> {
        let mut hidden = Vec::new();
        let mut pending = VecDeque::from([root.to_path_buf()]);
        while let Some(dir) = pending.pop_front() {
            let Ok(mut read_dir) = tokio::fs::read_dir(&dir).await else {
                continue;
            };
            while let Ok(Some(entry)) = read_dir.next_entry().await {
                let path = entry.path();
                if entry.file_type().await.map(|t| t.is_dir()).unwrap_or(false) {
                    pending.push_back(path);
                } else if !self.is_visible(&path).await {
                    let rel = path.strip_prefix(root).unwrap_or(&path);
                    hidden.push(
                        Path::new(printed_root)
                            .join(rel)
                            .to_string_lossy()
                            .into_owned(),
                    );
                }
            }
        }
        hidden
    }
}

/// 日志子树内检索结果的后处理：丢掉属于隐藏日志的行。
#[derive(Debug, Default)]
pub struct TerminalLogSearchView {
    hidden: Vec<String>,
}

impl TerminalLogSearchView {
    pub fn apply(&self, stdout: &str) -> String {
        stdout
            .lines()
            .filter(|line| !self.hidden.iter().any(|path| line_belongs_to(line, path)))
            .collect::<Vec<_>>()
            .join("\n")
    }
}

/// 读出的内容来自日志子树时脱敏，其余原样返回。
pub fn redact_terminal_log(resolved: &Path, content: String) -> String {
    if FileSecurityGuard::is_agent_readable_log_path(resolved) {
        redact_sensitive(content)
    } else {
        content
    }
}

fn line_belongs_to(line: &str, path: &str) -> bool {
    line.strip_prefix(path)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(RG_PATH_DELIMITERS))
}

async fn is_agent_owned_log(path: &Path) -> bool {
    let oneshot_prefix = format!("{ONESHOT_LOG_PREFIX}{ONESHOT_LOG_NAME_SEPARATOR}");
    if path
        .file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with(&oneshot_prefix))
    {
        return true;
    }
    let Ok(file) = tokio::fs::File::open(path).await else {
        return false;
    };
    let mut head = Vec::with_capacity(SESSION_LOG_HEADER_MAX_BYTES);
    if file
        .take(SESSION_LOG_HEADER_MAX_BYTES as u64)
        .read_to_end(&mut head)
        .await
        .is_err()
    {
        return false;
    }
    // 归属只认首行开头的固定片段：cwd 等后续字段里出现同样文字也不算。
    let agent_header = format!("{SESSION_LOG_HEADER_PREFIX}{SESSION_LOG_OWNER_AGENT}");
    head.starts_with(agent_header.as_bytes())
}
