//! 执行层推送阻断（[`super`]）的常量。哨兵是自定义协议名与 shim 标记，不依赖 git 的报错文案
//! （git-for-windows 有中文语言包，报错文案会被本地化）。

/// 哨兵协议名：推送 URL 被改写成 `<哨兵>://…`，git 找不到对应的 remote helper，推送在联网前失败。
macro_rules! scheme {
    () => {
        "stabledge-push-blocked"
    };
}

pub const PUSH_BLOCK_SCHEME: &str = scheme!();

/// 只改写推送的 URL（fetch 不受影响）。对已显式配置 `pushurl` 的 remote 不生效。
pub const PUSH_INSTEAD_OF_KEY: &str = concat!("url.", scheme!(), "://.pushInsteadOf");
/// 用来盖住显式 `pushurl`：git 不对 `pushurl` 应用 `pushInsteadOf`，只能按完整 URL 用
/// `insteadOf` 改写。代价：如果某个 remote 的 fetch URL 恰好与这个 `pushurl` 相同，fetch 也会失败。
pub const INSTEAD_OF_KEY: &str = concat!("url.", scheme!(), "://.insteadOf");
/// 推送 URL 的协议前缀，按顺序逐个注入 `pushInsteadOf`。scp 风格（`git@host:path`）不是 URL，
/// 由 SSH shim 兜住。
pub const NETWORK_URL_PREFIXES: &[&str] = &["https://", "http://", "ssh://", "git://"];

/// 判定 URL 是否指向本机：`file://` 与本机路径推到本机仓库，不算对外推送，不按完整 URL 追加改写项。
/// 带 `://` 的其余协议、scp 风格的 `host:path` 算对外；Windows 盘符（`C:\…`）按本机路径处理。
pub const FILE_SCHEME: &str = "file://";
pub const SCHEME_SEPARATOR: &str = "://";
pub const SCP_HOST_SEPARATOR: char = ':';
/// 盘符路径里冒号的位置（`C:` 的下标 1）。
pub const DRIVE_COLON_INDEX: usize = 1;
pub const PATH_SEPARATORS: &[char] = &['/', '\\'];

pub const ENV_GIT_SSH_COMMAND: &str = "GIT_SSH_COMMAND";
/// `GIT_SSH_COMMAND` 是一段 shell 函数，git 认不出 ssh 变体时会先跑一次 `-G` 探测；
/// 直接声明为 OpenSSH，端口等参数照常传。
pub const ENV_GIT_SSH_VARIANT: &str = "GIT_SSH_VARIANT";
pub const GIT_SSH_VARIANT_SSH: &str = "ssh";
macro_rules! shim_refusal {
    () => {
        ": ssh push refused by StablEdge"
    };
}

/// SSH shim：git 经 `sh -c` 执行。远端命令含 `receive-pack`（推送）就打印拒绝标记并退出，
/// 否则（`upload-pack`，即 fetch / clone）原样交给 ssh。Windows 上由内置 git 自带的 sh 执行，
/// macOS 上是系统 `/bin/sh`。`GIT_SSH_COMMAND` 优先于 `core.sshCommand`，`git -c` 盖不掉它。
/// echo 的参数写成两段引号拼接（sh 会拼成一个词）：变量值里没有完整的拒绝标记，
/// `env` / `set` 打印环境变量时不会被 [`BLOCKED_MARKERS`] 误判。
pub const SSH_SHIM: &str = concat!(
    "stabledge_ssh_guard(){ case \"$*\" in *receive-pack*) echo \"",
    scheme!(),
    "\"\"",
    shim_refusal!(),
    "\" >&2; exit 1;; esac; exec ssh \"$@\"; }; stabledge_ssh_guard"
);

/// 输出里认定「推送被执行层拦下」的标记（用 `concat!` 拼出来，源码里不出现完整字面量，
/// 受约束会话查看本仓库源码时不会误判）：
/// - git 按哨兵协议名找 remote helper 失败时报的命令名；
/// - SSH shim 的拒绝行。
pub const BLOCKED_MARKERS: &[&str] = &[
    concat!("remote-", scheme!()),
    concat!(scheme!(), shim_refusal!()),
];
/// 旧版 git 的报错把协议名放在引号里（含本地化后的弯引号）：哨兵后面紧跟这些字符之一也算被拦。
/// 不含 ASCII 双引号，免得代码里的字符串字面量被误判。
pub const CLOSING_QUOTES: &[char] = &['\'', '\u{2019}', '\u{201D}'];

/// 卫生项：认证失败时不弹交互提示，免得进程挂住。
pub const ENV_GIT_TERMINAL_PROMPT: &str = "GIT_TERMINAL_PROMPT";
pub const GIT_TERMINAL_PROMPT_OFF: &str = "0";
pub const ENV_GCM_INTERACTIVE: &str = "GCM_INTERACTIVE";
pub const GCM_INTERACTIVE_NEVER: &str = "never";

/// gh / glab 的令牌变量：设成哨兵值，盖掉本机保存的登录态（环境变量令牌优先）。哨兵后面跟的是
/// `-`，不是 [`BLOCKED_MARKERS`] / [`CLOSING_QUOTES`]，`gh auth token` 打印出来不算推送被拦。
pub const FORGE_TOKEN_ENVS: &[&str] = &[
    crate::cicd::constants::GH_TOKEN_ENV,
    crate::cicd::constants::GITLAB_TOKEN_ENV,
];
pub const FORGE_TOKEN_SENTINEL: &str = concat!(scheme!(), "-forge-token");

/// 探测当前目录 git 配置用的参数：remote 的 url / pushurl，以及 `url.*.insteadOf` 的简写。
/// 拿完整 URL 做改写前缀，比本地更短的 `insteadOf` / `pushInsteadOf` 更具体，最长匹配时优先。
pub const PROBE_GIT_PROGRAM: &str = "git";
pub const PROBE_GIT_ARGS: &[&str] = &[
    "config",
    "-z",
    "--get-regexp",
    r"^(remote\..*\.(url|pushurl)|url\..*\.insteadof)$",
];
pub const PROBE_TIMEOUT_SECS: u64 = 5;
pub const PROBE_OUTPUT_MAX_BYTES: usize = 64 * 1024;
/// 按探测结果追加的改写项上限，防止配置异常时把环境变量撑爆。
pub const PROBED_ENTRIES_MAX: usize = 64;
/// `git config -z` 的条目分隔符与键值分隔符。
pub const PROBE_ENTRY_SEPARATOR: char = '\0';
pub const PROBE_KEY_VALUE_SEPARATOR: char = '\n';
pub const REMOTE_SECTION_PREFIX: &str = "remote.";
pub const REMOTE_URL_SUFFIX: &str = ".url";
pub const REMOTE_PUSHURL_SUFFIX: &str = ".pushurl";
pub const URL_SECTION_PREFIX: &str = "url.";
pub const INSTEAD_OF_SUFFIX: &str = ".insteadof";

/// 审计 detail 的前缀与命令截断长度。
pub const AUDIT_DETAIL_PREFIX: &str = "exec-layer push blocked: ";
pub const AUDIT_COMMAND_MAX_CHARS: usize = 400;
/// 拒绝消息里附带的原始输出，stdout / stderr 各保留末尾这么多字符。
pub const DENIED_OUTPUT_TAIL_CHARS: usize = 2_000;
