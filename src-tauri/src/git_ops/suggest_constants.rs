//! AI 起草提交信息 / 合并请求描述的字面量与截断上限（§4.3、§7.3，零魔法值）。

use std::time::Duration;

// ---- diff 收集 ----

pub const ARG_NO_COLOR: &str = "--no-color";
pub const ARG_NO_EXT_DIFF: &str = "--no-ext-diff";
pub const ARG_NO_TEXTCONV: &str = "--no-textconv";
pub const ARG_STAT: &str = "--stat";
pub const ARG_LOG: &str = "log";
pub const ARG_NO_MERGES: &str = "--no-merges";
pub const ARG_SUBJECT_FORMAT: &str = "--format=%s";
pub const ARG_MAX_COUNT: &str = "-n";
/// 三点 diff：目标分支与当前分支分叉点到 HEAD 的改动。
pub const RANGE_SYMMETRIC: &str = "...";
pub const RANGE_TWO_DOT: &str = "..";
/// git 对二进制文件输出的 diff 行。
pub const MARK_BINARY_DIFF: &str = "Binary files ";
/// 新文件（未跟踪 / 无 HEAD）内容块的头与行前缀。
pub const NEW_FILE_HEADER: &str = "+++ b/";
pub const NEW_FILE_LINE_PREFIX: char = '+';
/// 截断时追加的标记（模型据此知道内容不完整）。
pub const TRUNCATED_MARKER: &str = "\n… (truncated)\n";

/// 单文件 diff 上限（字符）。
pub const FILE_DIFF_MAX_CHARS: usize = 6_000;
/// 全部 diff 上限（字符）；超出后其余文件只发文件名。
pub const TOTAL_DIFF_MAX_CHARS: usize = 40_000;
/// 读取新文件内容的上限（字节）。
pub const NEW_FILE_READ_MAX_BYTES: u64 = 64 * 1024;
/// 参与起草的文件数上限。
pub const MAX_FILES: usize = 300;
/// 风格参考：最近提交主题条数、合并请求的提交条数。
pub const RECENT_SUBJECTS: &str = "20";
pub const MR_COMMITS: &str = "100";

// ---- 敏感文件：只发文件名（§4.3） ----

pub const SENSITIVE_NAMES: &[&str] = &[
    ".env",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".git-credentials",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "credentials",
];
pub const SENSITIVE_PREFIXES: &[&str] = &[".env."];
pub const SENSITIVE_SUFFIXES: &[&str] = &[
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".keystore",
    ".jks",
    ".kdbx",
    ".ppk",
];
pub const SENSITIVE_KEYWORDS: &[&str] = &["secret", "credential", "password", "token"];

// ---- 仓库提交规范（风格优先级的第一档） ----

pub const COMMITLINT_FILES: &[&str] = &[
    ".commitlintrc",
    ".commitlintrc.json",
    ".commitlintrc.yml",
    ".commitlintrc.yaml",
    ".commitlintrc.js",
    ".commitlintrc.cjs",
    "commitlint.config.js",
    "commitlint.config.cjs",
    "commitlint.config.mjs",
    "commitlint.config.ts",
];
/// 从这些文档里只摘取和提交相关的行。
pub const CONVENTION_DOCS: &[&str] = &["CONTRIBUTING.md", ".github/CONTRIBUTING.md", "AGENTS.md"];
pub const CONVENTION_KEYWORDS: &[&str] = &["commit", "提交"];
/// 命中行前后各带几行上下文。
pub const CONVENTION_CONTEXT_LINES: usize = 2;
/// 每个规范来源的摘录上限（字符）。
pub const CONVENTION_MAX_CHARS: usize = 2_000;
pub const CONVENTION_READ_MAX_BYTES: u64 = 256 * 1024;

// ---- sidecar ----

pub const SIDECAR_PATH: &str = "/api/v1/git/commit-message";
/// 起草等待上限：模型生成 + 网络。
pub const SIDECAR_TIMEOUT: Duration = Duration::from_secs(90);
/// 发给 sidecar 的起草类型（与 `python/app/api/git_constants.py` 一致）。
pub const KIND_COMMIT: &str = "commit";
pub const KIND_MERGE_REQUEST: &str = "merge_request";
/// 模型 key / 界面语言长度上限。
pub const MODEL_KEY_MAX_CHARS: usize = 200;
pub const LOCALE_MAX_CHARS: usize = 35;
