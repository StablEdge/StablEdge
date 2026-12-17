//! 提交 / 合并 / 钩子 / 身份的字面量（单一来源，零魔法值）。
//!
//! 失败特征串在 C locale 下匹配（见 `sync_constants::NON_INTERACTIVE_ENV`），统一小写比较。

use std::time::Duration;

// ---- 提交 ----

pub const ARG_ONLY: &str = "--only";
pub const ARG_MESSAGE_FILE: &str = "-F";
pub const ARG_END_OF_OPTIONS: &str = "--";
/// 只去掉首尾空行与行尾空白，保留以 `#` 开头的行（如 `#123 fix`），提交信息原样写入。
pub const ARG_CLEANUP_WHITESPACE: &str = "--cleanup=whitespace";
pub const ARG_RESET: &str = "reset";
pub const ARG_QUIET: &str = "-q";
/// 路径按字面匹配（文件名里的 `*`、`:` 不当作通配 / 魔法前缀）。
pub const ENV_LITERAL_PATHSPECS: (&str, &str) = ("GIT_LITERAL_PATHSPECS", "1");
pub const ARG_SHORT: &str = "--short";
/// 带钩子的提交 / 合并超时：husky、lint-staged 等常跑几十秒（§4.3）。
pub const COMMIT_TIMEOUT: Duration = Duration::from_secs(300);
/// 提交信息上限（字节），防止把整段日志当提交信息。
pub const COMMIT_MESSAGE_MAX_BYTES: usize = 64 * 1024;
/// 单次提交勾选的路径上限。
pub const COMMIT_MAX_PATHS: usize = 5000;
/// 提交信息临时文件名前缀（放系统临时目录，提交后删除）。
pub const MESSAGE_FILE_PREFIX: &str = "stabledge-commit-msg-";
pub const MESSAGE_FILE_SUFFIX: &str = ".txt";

pub const MARK_NOTHING_TO_COMMIT: &[&str] = &[
    "nothing to commit",
    "no changes added to commit",
    "nothing added to commit",
];
pub const MARK_IDENTITY: &[&str] = &[
    "please tell me who you are",
    "unable to auto-detect email address",
    "empty ident name",
];
pub const MARK_UNMERGED: &[&str] = &[
    "you have unmerged paths",
    "committing is not possible because you have unmerged files",
    "cannot do a partial commit during a merge",
];

// ---- 钩子 ----

pub const CFG_HOOKS_PATH: &str = "core.hooksPath";
pub const ARG_GIT_PATH: &str = "--git-path";
pub const HOOKS_DIR: &str = "hooks";
/// 提交 / 合并会触发、失败时会中止操作的钩子。
pub const HOOK_NAMES: &[&str] = &[
    "pre-commit",
    "prepare-commit-msg",
    "commit-msg",
    "pre-merge-commit",
];
/// 钩子输出只回传末尾这么多字符。
pub const HOOK_OUTPUT_TAIL_CHARS: usize = 4000;
/// 钩子缺命令（PATH 环境问题）的特征。
pub const MARK_COMMAND_MISSING: &[&str] = &[
    "command not found",
    ": not found",
    "is not recognized as an internal or external command",
];
/// 终端颜色控制序列的起始字节（钩子输出常带颜色）。
pub const ANSI_ESCAPE: char = '\u{1b}';
pub const ANSI_CSI_OPEN: char = '[';

// ---- 钩子 PATH（§4.3） ----

pub const ENV_PATH: &str = "PATH";
pub const ENV_SHELL: &str = "SHELL";
/// macOS 取不到 `SHELL` 时的默认登录 shell。
pub const DEFAULT_LOGIN_SHELL: &str = "/bin/zsh";
/// 以登录 + 交互方式启动 shell，读出用户配置里的 PATH（nvm、Homebrew 等）。
pub const LOGIN_SHELL_ARGS: &[&str] = &["-ilc", "printf '%s' \"$PATH\""];
pub const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(5);

// ---- 身份 ----

/// 旧版自动建库写入的占位身份；提交前提示用户「将以 xxx 身份提交」。
pub const PLACEHOLDER_IDENTITY_NAME: &str = "StablEdge Agent";

// ---- 合并 ----

pub const ARG_MERGE: &str = "merge";
pub const ARG_ABORT: &str = "--abort";
pub const MARK_ALREADY_UP_TO_DATE: &[&str] = &["already up to date", "already up-to-date"];
pub const MARK_FAST_FORWARD: &[&str] = &["fast-forward"];
pub const MARK_NOT_SOMETHING_TO_MERGE: &[&str] = &["not something we can merge"];
/// 冲突标记（行首）。
pub const CONFLICT_START: &str = "<<<<<<< ";
pub const CONFLICT_END: &str = ">>>>>>> ";
/// 检查冲突标记时最多读取的文件大小。
pub const CONFLICT_SCAN_MAX_BYTES: u64 = 8 * 1024 * 1024;

// ---- 让 Agent 处理（§4.9） ----

/// 交给 Agent 的输出末尾上限（字符）。
pub const ASSIST_DETAIL_MAX_CHARS: usize = 4000;
/// 背景里列出的文件数上限。
pub const ASSIST_MAX_FILES: usize = 200;
