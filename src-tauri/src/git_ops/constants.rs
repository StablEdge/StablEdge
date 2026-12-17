//! `git_ops` 域的字面量与阈值常量（单一来源，零魔法值，§1.2）。
//!
//! 所有 git 子命令 / flag / 本地身份 / 提交信息模板只在此声明一次；写链业务
//! （[`super::repo`]）一律 `constants::XXX` 引用。

use std::time::Duration;

/// 仓库探测 / 初始化子命令与 flag。
pub const ARG_REV_PARSE: &str = "rev-parse";
pub const ARG_GIT_DIR: &str = "--git-dir";
pub const ARG_INIT: &str = "init";
pub const ARG_CONFIG: &str = "config";
pub const ARG_LOCAL: &str = "--local";

/// 仓库目录名；祖先目录出现它即视为已在别的仓库里。
pub const GIT_DIR_NAME: &str = ".git";
/// 新建仓库的本地忽略文件（相对 `.git`），不入库、不影响用户的 `.gitignore`。
pub const INFO_EXCLUDE_RELPATH: &str = "info/exclude";
/// 首次提交前写入本地忽略的常见依赖与构建产物。
pub const DEFAULT_EXCLUDES: &[&str] = &[
    "node_modules/",
    "target/",
    "dist/",
    "build/",
    "out/",
    ".next/",
    ".nuxt/",
    ".venv/",
    "venv/",
    "__pycache__/",
    "*.pyc",
    ".gradle/",
    ".idea/",
    ".DS_Store",
    "Thumbs.db",
];

/// 暂存 / 提交子命令与 flag。
pub const ARG_ADD: &str = "add";
pub const ARG_ADD_ALL: &str = "-A";
pub const ARG_COMMIT: &str = "commit";
pub const ARG_MESSAGE_FLAG: &str = "-m";
pub const ARG_ALLOW_EMPTY: &str = "--allow-empty";

/// 提交身份（不写凭据、不触网；SEC7）。不再写占位身份：首提用用户已有的身份，
/// 没有时由用户在 §4.6 引导里填写，并选择写入全局或只写当前仓库。
pub const CFG_USER_NAME_KEY: &str = "user.name";
pub const CFG_USER_EMAIL_KEY: &str = "user.email";
pub const ARG_GET: &str = "--get";
pub const ARG_GLOBAL: &str = "--global";
/// 身份字段长度上限（字符），防止把整段文本当姓名写进配置。
pub const IDENTITY_FIELD_MAX_CHARS: usize = 200;

/// 提交信息模板。
pub const INITIAL_COMMIT_MESSAGE: &str = "stabledge: initialize repository";

/// 网络操作（fetch / pull）超时：远超本地读操作的 5 秒，超时后结束子进程。
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
/// 本地写操作（切换分支检出整棵树、stash）超时。
pub const LOCAL_WRITE_TIMEOUT: Duration = Duration::from_secs(60);

/// `index.lock` 锁竞争时的有限重试（E3：仅瞬时失败重试）。
pub const GIT_LOCK_MARKER: &str = "index.lock";
pub const LOCK_RETRY_MAX: u32 = 3;
pub const LOCK_RETRY_BACKOFF_MS: u64 = 120;
