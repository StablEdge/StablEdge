//! 推送 / 远端地址 / 广播原因的字面量（单一来源，零魔法值）。

// ---- 推送 ----

pub const ARG_PUSH: &str = "push";
pub const ARG_PORCELAIN: &str = "--porcelain";
pub const ARG_SET_UPSTREAM: &str = "--set-upstream";
pub const REFS_HEADS_PREFIX: &str = "refs/heads/";
/// `git push --porcelain` 每个地址的分段头与结束行。
pub const PORCELAIN_TO_PREFIX: &str = "To ";
pub const PORCELAIN_DONE: &str = "Done";
/// porcelain 引用行的状态字符。
pub const FLAG_REJECTED: char = '!';
pub const FLAG_UP_TO_DATE: char = '=';
/// 推送时默认发布到的远端。
pub const DEFAULT_REMOTE: &str = "origin";
/// 上游所在远端与远端引用，NUL 分隔。
pub const UPSTREAM_TARGET_FORMAT: &str = "--format=%(upstream:remotename)%00%(upstream:remoteref)";
/// 比较地址时忽略的仓库后缀。
pub const GIT_URL_SUFFIX: &str = ".git";

pub const MARK_REJECTED: &[&str] = &[
    "[rejected]",
    "non-fast-forward",
    "fetch first",
    "updates were rejected",
];
/// 各平台受保护分支拒绝推送的特征（小写）。
pub const MARK_PROTECTED: &[(&str, &[&str])] = &[
    (
        "github",
        &[
            "protected branch hook declined",
            "gh006",
            "protected branch update failed",
        ],
    ),
    (
        "gitlab",
        &[
            "you are not allowed to push code to protected branches",
            "you are not allowed to force push code to a protected branch",
        ],
    ),
    ("gitee", &["protected branch", "受保护分支"]),
    (
        "gitea",
        &["protected branch", "not allowed to push to protected"],
    ),
];

// ---- 远端与推送地址（§4.10.4） ----

pub const ARG_REMOTE: &str = "remote";
pub const ARG_REMOTE_ADD: &str = "add";
pub const ARG_SET_URL: &str = "set-url";
pub const ARG_ADD_FLAG: &str = "--add";
pub const ARG_DELETE_FLAG: &str = "--delete";
pub const ARG_PUSH_FLAG: &str = "--push";
pub const ARG_UNSET_ALL: &str = "--unset-all";
pub const ARG_GET_ALL: &str = "--get-all";
pub const CFG_REMOTE_PREFIX: &str = "remote.";
pub const CFG_URL_SUFFIX: &str = ".url";
pub const CFG_PUSHURL_SUFFIX: &str = ".pushurl";
/// 允许的地址协议前缀；另接受本机绝对路径和 scp 形式（`user@host:path`）。
pub const URL_SCHEMES: &[&str] = &["https://", "http://", "ssh://", "git://", "file://"];
pub const URL_SCHEME_SEPARATOR: &str = "://";
/// 远端助手形式 `<名字>::<地址>` 的分隔符；名字由字母、数字和下面几个符号组成。
pub const REMOTE_HELPER_SEPARATOR: &str = "::";
pub const REMOTE_HELPER_NAME_PUNCT: &[char] = &['+', '-', '.'];
/// scp 形式的主机名最少字符数：单字母留给盘符（`C:repo`），不当主机名。
pub const SCP_HOST_MIN_CHARS: usize = 2;
/// 唯一放行的空白字符，而且只在本机绝对路径里放行；其余空白和控制字符一律拒。
pub const PATH_SPACE: char = ' ';
/// `git remote set-url --delete` 把参数当正则；删除时转义这些字符。
pub const REGEX_META: &[char] = &[
    '\\', '.', '[', ']', '(', ')', '*', '+', '?', '^', '$', '|', '{', '}',
];
pub const REGEX_ANCHOR_START: &str = "^";
pub const REGEX_ANCHOR_END: &str = "$";
/// 远端名长度上限。
pub const REMOTE_NAME_MAX_CHARS: usize = 100;

// ---- `git_repo_changed` 的 reason（§7.1） ----

pub const REASON_SWITCH: &str = "switch";
pub const REASON_STASH: &str = "stash";
pub const REASON_FETCH: &str = "fetch";
pub const REASON_PULL: &str = "pull";
pub const REASON_COMMIT: &str = "commit";
pub const REASON_PUSH: &str = "push";
pub const REASON_MERGE: &str = "merge";
pub const REASON_RESOLVE: &str = "resolve";
pub const REASON_REMOTE: &str = "remote";
pub const REASON_IDENTITY: &str = "identity";
pub const REASON_INIT: &str = "init";
pub const REASON_WORKTREE: &str = "worktree";
