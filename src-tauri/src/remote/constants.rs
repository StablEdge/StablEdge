//! `remote/` 域零魔法值常量（对应《工程化强制性要求》§1.2）。
//!
//! SSH 连接的端口、超时、重试、keepalive、缓冲上限等**只**在此定义一次，
//! 其它 remote 子模块与命令层一律引用本文件，不得内联字面量。

/// TCP 连接 + 握手总超时（秒）。超过即判为连接失败（可重试）。
pub const CONNECT_TIMEOUT_SECS: u64 = 15;

/// SFTP 单次请求响应超时（秒），交给 `SftpSession::set_timeout`。
pub const SFTP_TIMEOUT_SECS: u64 = 20;

/// russh 会话 keepalive 间隔（秒）。0 表示关闭；这里启用以便尽早发现半开连接。
pub const KEEPALIVE_INTERVAL_SECS: u64 = 30;

/// 连续多少个 keepalive 无响应后判定连接已死。
pub const KEEPALIVE_MAX_MISSED: usize = 3;

/// 瞬时错误（连接 / 超时）自动重连的最大次数。
pub const RECONNECT_MAX_RETRIES: usize = 3;

/// 指数退避的基准毫秒；第 n 次退避 = `RECONNECT_BACKOFF_BASE_MS * 2^n`，
/// 上限 `RECONNECT_BACKOFF_MAX_MS`。
pub const RECONNECT_BACKOFF_BASE_MS: u64 = 500;

/// 指数退避的上限毫秒。
pub const RECONNECT_BACKOFF_MAX_MS: u64 = 8_000;

/// SFTP `read_text` 一次读入内存的上限（字节）。超过返回结构化错误，避免 OOM。
pub const SFTP_READ_MAX_BYTES: usize = 8 * 1024 * 1024;

/// 远端目录列表一次返回的条目上限，避免超大目录拖垮 UI。
pub const REMOTE_DIR_ENTRIES_MAX: usize = 5_000;

/// 同一 SSH 会话上同时占用 SFTP handle 的操作上限。
///
/// russh-sftp 会按服务器 `limits@openssh.com` 的 `max-open-handles` 拦截
/// `opendir`/`open`；文件树展开 / 规则发现会并发 `list_dir`。再叠加该库
/// `File` drop 走 `close_nowait`、客户端计数器可能不回退，必须把并发压在
/// 服务器上限之下。
pub const SFTP_MAX_CONCURRENT_OPS: usize = 8;

/// `list_dir` 撞上 handle 上限后的重试次数（不含第一次）。
pub const SFTP_HANDLE_LIMIT_RETRIES: u32 = 2;

/// handle 上限重试间隔（毫秒）：给其它操作关掉 handle / 重建 SFTP 子系统留时间。
pub const SFTP_HANDLE_LIMIT_RETRY_MS: u64 = 80;

/// SSH exec（agent oneshot 分流）stdout / stderr 各自的采集上限（字节）。
/// 仅防 OOM；面向模型的展示截断在安全网关 shell 路由另有更小上限。
pub const EXEC_OUTPUT_MAX_BYTES: usize = 512 * 1024;

/// `sftp::list_dir` 静默隐藏的版本库目录名；远端规则索引的 find 按同一口径剪枝。
pub const HIDDEN_VCS_DIR: &str = ".git";

/// `sftp::list_dir` 静默隐藏的 Office 锁文件前缀。
pub const HIDDEN_LOCK_FILE_PREFIX: &str = "~$";

/// 远端 OS 探测（`uname -s`）的超时秒数。超时按 unknown 处理，不阻断连接。
pub const OS_PROBE_TIMEOUT_SECS: u64 = 5;

/// keyring 中 SSH 凭据槽的 slot 前缀（与 `security/keyring.rs` 的
/// `<tenant_id>:<user_hash>:<slot>` 布局对齐，此处提供 `<slot>` 段的构造零件）。
pub const KEYRING_SLOT_SSH_PASSWORD: &str = "ssh_password";

/// keyring 中 SSH 私钥 passphrase 槽名段。
pub const KEYRING_SLOT_SSH_PASSPHRASE: &str = "ssh_passphrase";
