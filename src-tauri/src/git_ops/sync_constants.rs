//! 分支 / 同步 / 非交互认证环境的字面量（单一来源，零魔法值）。
//!
//! git / ssh 的失败特征字符串在 C locale 下匹配（见 [`NON_INTERACTIVE_ENV`]），
//! 统一小写比较。

// ---- 非交互环境 ----

/// 禁止 git 在终端询问凭据，固定英文输出（错误分类依赖英文特征串）。
pub const NON_INTERACTIVE_ENV: &[(&str, &str)] = &[
    ("GIT_TERMINAL_PROMPT", "0"),
    ("LC_ALL", "C"),
    ("LANG", "C"),
    ("LANGUAGE", "C"),
];
/// 用户未自定义 SSH 程序时注入：口令 / 指纹确认直接失败而不是挂起。
pub const ENV_GIT_SSH_COMMAND: &str = "GIT_SSH_COMMAND";
pub const ENV_GIT_SSH: &str = "GIT_SSH";
pub const SSH_BATCH_COMMAND: &str = "ssh -o BatchMode=yes";
pub const CFG_CORE_SSH_COMMAND: &str = "core.sshCommand";
pub const ARG_GET: &str = "--get";

// ---- 分支 ----

pub const ARG_FOR_EACH_REF: &str = "for-each-ref";
pub const ARG_SORT_RECENT: &str = "--sort=-committerdate";
/// 本地分支：名称、上游、跟踪状态、是否当前分支。字段以 NUL 分隔、记录以换行分隔。
pub const LOCAL_BRANCH_FORMAT: &str =
    "--format=%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)";
/// 远程分支：完整引用名、符号引用目标（`origin/HEAD` 有值，需跳过）。
pub const REMOTE_BRANCH_FORMAT: &str = "--format=%(refname)%00%(symref)";
pub const REFS_HEADS: &str = "refs/heads";
pub const REFS_HEADS_PREFIX: &str = "refs/heads/";
pub const REFS_REMOTES: &str = "refs/remotes";
pub const REFS_REMOTES_PREFIX: &str = "refs/remotes/";
/// `%(HEAD)` 标记当前分支的字符。
pub const HEAD_MARKER: &str = "*";
pub const ARG_REMOTE: &str = "remote";
pub const ARG_BRANCH: &str = "branch";
pub const ARG_SHOW_CURRENT: &str = "--show-current";

pub const ARG_WORKTREE: &str = "worktree";
pub const ARG_LIST: &str = "list";
pub const ARG_PORCELAIN: &str = "--porcelain";
pub const WORKTREE_LINE_PREFIX: &str = "worktree ";
pub const WORKTREE_BRANCH_PREFIX: &str = "branch ";

pub const ARG_CHECK_REF_FORMAT: &str = "check-ref-format";
pub const ARG_BRANCH_FLAG: &str = "--branch";
pub const ARG_REV_PARSE: &str = "rev-parse";
pub const ARG_VERIFY: &str = "--verify";
pub const ARG_QUIET: &str = "--quiet";
pub const ARG_SWITCH: &str = "switch";
pub const ARG_CREATE: &str = "-c";
pub const ARG_TRACK: &str = "--track";
pub const ARG_NO_GUESS: &str = "--no-guess";

pub const ARG_STATUS: &str = "status";
pub const ARG_PORCELAIN_V1: &str = "--porcelain=v1";
pub const ARG_UNTRACKED_ALL: &str = "--untracked-files=all";
/// porcelain 记录 `XY<SP><path>` 的最小长度，以及重命名 / 复制 / 未跟踪的状态字符。
pub const PORCELAIN_ENTRY_MIN_LEN: usize = 3;
pub const PORCELAIN_RENAME_FLAGS: &[u8] = b"RC";
pub const PORCELAIN_UNTRACKED: u8 = b'?';

// ---- stash ----

pub const ARG_STASH: &str = "stash";
pub const ARG_PUSH: &str = "push";
pub const ARG_INCLUDE_UNTRACKED: &str = "-u";
pub const ARG_MESSAGE: &str = "-m";
pub const ARG_APPLY: &str = "apply";
pub const ARG_POP: &str = "pop";
pub const ARG_DROP: &str = "drop";
/// 列表格式：`stash@{n}`、提交号、主题（`On <branch>: <message>`）。
pub const STASH_LIST_FORMAT: &str = "--format=%gd%x00%H%x00%gs";
pub const REFS_STASH: &str = "refs/stash";
/// 自动暂存信息前缀；后接原分支名，用于切回时识别可恢复的暂存。
pub const AUTO_STASH_PREFIX: &str = "stabledge: auto-stash on ";

// ---- fetch / pull ----

pub const ARG_FETCH: &str = "fetch";
pub const ARG_PRUNE: &str = "--prune";
pub const ARG_ALL: &str = "--all";
pub const ARG_PULL: &str = "pull";
pub const ARG_FF_ONLY: &str = "--ff-only";
pub const ARG_NO_REBASE: &str = "--no-rebase";
pub const ARG_NO_EDIT: &str = "--no-edit";
pub const UPSTREAM_REMOTE_FORMAT: &str = "--format=%(upstream:remotename)";
pub const ARG_DIFF: &str = "diff";
pub const ARG_NAME_ONLY: &str = "--name-only";
pub const ARG_DIFF_FILTER_UNMERGED: &str = "--diff-filter=U";
pub const ARG_NUL: &str = "-z";
/// `HEAD` 前后对比，用于判断拉取是否真的带来了新提交。
pub const ARG_HEAD: &str = "HEAD";

// ---- 失败特征（小写） ----

pub const MARK_WOULD_OVERWRITE: &[&str] = &["would be overwritten", "untracked working tree files"];
pub const MARK_BRANCH_IN_USE: &[&str] =
    &["is already checked out at", "is already used by worktree"];
pub const MARK_NOT_FF: &[&str] = &["not possible to fast-forward", "diverging branches"];
pub const MARK_NO_UPSTREAM: &[&str] = &[
    "no tracking information",
    "there is no tracking information",
];
pub const MARK_CONFLICT: &[&str] = &["conflict", "automatic merge failed"];
pub const MARK_HOST_KEY: &[&str] = &["host key verification failed"];
pub const MARK_AUTH: &[&str] = &[
    "permission denied (publickey",
    "authentication failed",
    "could not read username",
    "could not read password",
    "terminal prompts disabled",
    "invalid username or password",
    "access denied",
    "http basic: access denied",
    "the requested url returned error: 403",
    "the requested url returned error: 401",
];
pub const MARK_NETWORK: &[&str] = &[
    "could not resolve host",
    "connection timed out",
    "connection refused",
    "network is unreachable",
    "failed to connect",
    "operation timed out",
    "could not connect to server",
    "connection reset",
];
