//! `git_status` 域的字面量与阈值常量（单一来源）。
//!
//! 遵循 `docs/工程化强制性要求.md` §1.2 "零魔法值"：git 可执行名、固定
//! 参数白名单、超时、输出截断长度、porcelain 状态字符等只在此声明一次，
//! 业务函数（[`super::status`] / [`super::parser`]）一律 `constants::XXX` 引用。

use std::time::Duration;

/// `git rev-parse --show-toplevel`：定位仓库根目录。
pub const ARG_REV_PARSE: &str = "rev-parse";
pub const ARG_SHOW_TOPLEVEL: &str = "--show-toplevel";

/// `git status --porcelain=v1 --untracked-files=all -z`：稳定机读 + NUL 分隔，
/// 路径 verbatim（不受 `core.quotepath` 影响），避免转义解析歧义。
pub const ARG_STATUS: &str = "status";
pub const ARG_PORCELAIN_V1: &str = "--porcelain=v1";
pub const ARG_UNTRACKED_ALL: &str = "--untracked-files=all";
pub const ARG_NUL_TERMINATED: &str = "-z";

/// 仓库展示元数据：当前分支名与 Git 用户名。
pub const ARG_BRANCH: &str = "branch";
pub const ARG_SHOW_CURRENT: &str = "--show-current";
pub const ARG_CONFIG: &str = "config";
pub const ARG_GET: &str = "--get";
pub const ARG_USER_NAME: &str = "user.name";

/// 远端地址：`git config -z --get-regexp <pattern>`，输出 `key\nvalue\0`。
pub const ARG_GET_REGEXP: &str = "--get-regexp";
pub const ARG_CONFIG_NUL: &str = "-z";
pub const REMOTE_URL_PATTERN: &str = r"^remote\..+\.(url|pushurl)$";
pub const REMOTE_KEY_PREFIX: &str = "remote.";
pub const REMOTE_KEY_URL_SUFFIX: &str = ".url";
pub const REMOTE_KEY_PUSHURL_SUFFIX: &str = ".pushurl";
/// 惯例主远端，展示时排在首位。
pub const DEFAULT_REMOTE_NAME: &str = "origin";

/// 上游与领先 / 落后：`git for-each-ref --format=<fmt> refs/heads/<branch>`。
pub const ARG_FOR_EACH_REF: &str = "for-each-ref";
pub const TRACKING_FORMAT: &str = "--format=%(upstream:short)%00%(upstream:track,nobracket)";
pub const REFS_HEADS_PREFIX: &str = "refs/heads/";
/// `%(upstream:track,nobracket)` 的英文关键字（配合 C locale 输出）。
pub const TRACK_AHEAD: &str = "ahead";
pub const TRACK_BEHIND: &str = "behind";
pub const TRACK_GONE: &str = "gone";
/// 固定 git 输出为英文，`track` / 错误特征字符串才能稳定解析。
pub const LOCALE_ENV: &[(&str, &str)] = &[("LC_ALL", "C"), ("LANG", "C"), ("LANGUAGE", "C")];

/// 游离 HEAD 的短提交号：`git rev-parse --short HEAD`。
pub const ARG_SHORT: &str = "--short";
pub const ARG_HEAD: &str = "HEAD";

pub const ARG_SHOW: &str = "show";

/// `git show` 的对象前缀：HEAD 提交树下的路径（`HEAD:<repo-relative-path>`）。
pub const HEAD_OBJECT_PREFIX: &str = "HEAD:";

/// 单条 git 子进程的最大执行时长；超时按可重试错误处理（仓库巨大 / 磁盘卡顿）。
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(5);

/// 进入解析前对 stdout 的截断上限（字节）。porcelain 输出体量与改动文件数
/// 成正比，超大仓库的极端改动量下限制内存与解析耗时。
pub const MAX_STDOUT_BYTES: usize = 4 * 1024 * 1024;

/// 错误消息里 stderr 预览的截断上限（字节）；满足 E2/SEC6 "带可定位信息但
/// 不回流大段内容"。
pub const MAX_STDERR_PREVIEW_BYTES: usize = 512;

/// `git rev-parse` 在"目录不在任何 git 仓库内"时的退出码。区别于其它非零退出
/// （视为执行异常）。
pub const NOT_A_REPO_EXIT_CODE: i32 = 128;

/// 子仓库发现：向下扫描的最大目录层数（项目根的直接子目录为第 1 层）。
pub const DISCOVER_MAX_DEPTH: usize = 3;
/// 子仓库发现：最多检查的目录数与最多返回的仓库数，防止超大目录拖慢每次 git 命令。
pub const DISCOVER_MAX_DIRS: usize = 4000;
pub const DISCOVER_MAX_REPOS: usize = 64;
/// 子仓库发现结果的缓存时长；新 clone 的仓库最迟这么久后可见。
pub const DISCOVER_CACHE_TTL: Duration = Duration::from_secs(5);
/// 子仓库发现时不进入的目录（隐藏目录另行整体跳过）。
pub const DISCOVER_SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "venv",
    "__pycache__",
    "vendor",
    "bower_components",
];

/// `unavailable_reason` 取值：git 可执行不在 PATH。
pub const UNAVAILABLE_GIT_NOT_FOUND: &str = "git_not_found";

/// 每次状态刷新最多为多少个改动读取修改时间；超出的条目 `mtime_ms` 为空，
/// 避免大量未跟踪产物时每轮轮询都逐个 stat。
pub const MTIME_MAX_FILES: usize = 5000;

/// porcelain 记录的字段最小长度：`X` `Y` + 空格 + 至少 1 字节路径。
pub const PORCELAIN_MIN_FIELD_LEN: usize = 3;

/// porcelain XY 状态字符。
pub const STATUS_UNTRACKED: u8 = b'?';
pub const STATUS_ADDED: u8 = b'A';
pub const STATUS_DELETED: u8 = b'D';
pub const STATUS_RENAMED: u8 = b'R';
pub const STATUS_COPIED: u8 = b'C';
pub const STATUS_UNMERGED: u8 = b'U';
/// 未合并条目的 XY 组合：`DD` / `AA`，或任一位为 `U`（porcelain v1 文档）。
pub const UNMERGED_BOTH: &[[u8; 2]] = &[[b'D', b'D'], [b'A', b'A']];

/// 当前生效的提交邮箱（悬停展示、身份检查）。
pub const ARG_USER_EMAIL: &str = "user.email";

/// gitdir 下的进行中操作标记（§4.8.2）。
pub const MERGE_HEAD: &str = "MERGE_HEAD";
pub const MERGE_MSG: &str = "MERGE_MSG";
pub const REBASE_MARKERS: &[&str] = &["rebase-merge", "rebase-apply"];
pub const CHERRY_PICK_HEAD: &str = "CHERRY_PICK_HEAD";
pub const REVERT_HEAD: &str = "REVERT_HEAD";
pub const BISECT_LOG: &str = "BISECT_LOG";
/// `MERGE_MSG` 里 git 写入的注释行前缀（预填提交信息时去掉）。
pub const COMMENT_PREFIX: &str = "#";
