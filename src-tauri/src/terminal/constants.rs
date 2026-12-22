//! Terminal session 的具名常量（零魔法值，单一来源）。

/// 同时存活的 session 上限（agent + user 合计）。超过即拒绝新建，避免长寿命
/// 进程无限堆积拖垮宿主。
pub const MAX_LIVE_SESSIONS: usize = 32;

/// Agent 常驻终端空闲多久后自动回收（秒）：命令已跑完、停在提示符，且这么久
/// 没有读写。仍在跑命令的会话（如 dev server）与用户终端不受影响。
pub const AGENT_IDLE_TIMEOUT_SECS: u64 = 30 * 60;

/// 空闲回收的清扫间隔（秒）。
pub const AGENT_IDLE_SWEEP_INTERVAL_SECS: u64 = 60;

/// 单个 session 内存中保留的输出环形缓冲上限（字节）。超过按最旧优先丢弃；
/// 完整历史以工作区 log 文件为准。
pub const OUTPUT_BUFFER_MAX_BYTES: usize = 256 * 1024;

/// 一次 read / wait 返回给调用方的输出尾部上限（字节），控制回流模型的预算。
pub const READ_TAIL_MAX_BYTES: usize = 32 * 1024;

/// UI 每次增量读取最多返回的原始字节数。限制单次 base64/JSON IPC 与 xterm
/// 解析任务，避免长时间隐藏或持续输出后形成主线程长任务。
pub const READ_CHUNK_MAX_BYTES: usize = 32 * 1024;

/// UI 阻塞等待输出的最长单次时长。较短超时让标签重新激活时最多等待一拍，
/// 同时把空闲 IPC 从每秒约 8 次降到每秒 1 次。
pub const READ_CHUNK_WAIT_MAX_MS: u64 = 1_000;

/// `wait` 允许的最大阻塞时长（秒），与 `shell_execute` oneshot 上限对齐。
pub const WAIT_MAX_TIMEOUT_SECS: u64 = 3600;

/// `wait` 缺省阻塞时长（秒）。
pub const WAIT_DEFAULT_TIMEOUT_SECS: u64 = 30;

/// persistent session 日志在工作区内的相对目录段：
/// `<workspace>/.stabledge/.cache/terminal_log/<shell_id>.txt`。
pub const LOG_DIR_COMPONENTS: &[&str] =
    &[crate::product::PROJECT_DATA_DIR, ".cache", "terminal_log"];

/// 日志文件扩展名。
pub const LOG_FILE_EXTENSION: &str = "txt";

/// oneshot 输出超限时的全文日志文件名前缀：`oneshot-<tool_call_id>.txt`，与
/// persistent 日志同目录、同一保留策略。
pub const ONESHOT_LOG_PREFIX: &str = "oneshot";
/// oneshot 日志文件名里调用 id 段的最大字符数（只保留 ASCII 字母数字、`-`、`_`）。
pub const ONESHOT_LOG_ID_MAX_CHARS: usize = 64;
/// session 日志首行前缀，后跟 `owner=<user|agent> kind=… shell=… cwd=…`。同目录里
/// 用户终端与 Agent 终端混放，接手方与读取策略靠它分辨。
pub const SESSION_LOG_HEADER_PREFIX: &str = "[stabledge terminal]";
/// 首行里标明 Agent 创建的片段（serde 名 `agent`，见 `TerminalOwner`）。
pub const SESSION_LOG_OWNER_AGENT: &str = " owner=agent ";
/// 读取首行判定归属时最多读多少字节。
pub const SESSION_LOG_HEADER_MAX_BYTES: usize = 512;

/// 日志保留策略：单个 terminal_log 文件的最大保留时长（秒）。超期且非活跃
/// session 的日志在下次清理扫描时删除。默认 7 天。
pub const LOG_RETENTION_MAX_AGE_SECS: u64 = 7 * 24 * 60 * 60;

/// 日志保留策略：单个工作区 terminal_log 目录的总大小上限（字节）。超出后按
/// 最旧优先删除非活跃日志，直至回落到上限内。默认 128 MiB。
pub const LOG_RETENTION_MAX_TOTAL_BYTES: u64 = 128 * 1024 * 1024;

/// 每个 session 的异步日志队列容量。按本地 PTY 8KiB 读取块估算，最多暂存约
/// 2MiB；队列满时优先保证终端交互，并在日志恢复写入后记录丢弃字节数。
pub const LOG_WRITE_QUEUE_CAPACITY: usize = 256;

/// SSH 远端 pty 请求的 TERM 类型（xterm.js 前端可完整解析其控制序列）。
pub const SSH_TERM_TYPE: &str = "xterm-256color";

/// 旧前端未传首帧网格时的兼容默认值。
pub const TERMINAL_INITIAL_ROWS_DEFAULT: u16 = 30;
pub const TERMINAL_INITIAL_COLS_DEFAULT: u16 = 120;
/// IPC 输入的安全边界，避免异常尺寸压垮 PTY 后端。
pub const TERMINAL_GRID_MIN: u16 = 2;
pub const TERMINAL_GRID_MAX: u16 = 1000;

/// 工作区历史中单条命令的最大字符数。
pub const HISTORY_COMMAND_MAX_CHARS: usize = 4096;
/// 历史查询默认和最大返回条数。
pub const HISTORY_QUERY_DEFAULT: u32 = 100;
pub const HISTORY_QUERY_MAX: u32 = 500;
/// 每个工作区最多保留的历史条目数。
pub const HISTORY_RETAIN_MAX: i64 = 5000;
/// 新终端注入 Shell 原生行编辑器的最近命令数。
pub const HISTORY_PRELOAD_LIMIT: u32 = 50;
/// Bash Shell Integration 在 bundle resource 根下的位置。
pub const BASH_INTEGRATION_RELATIVE_PATH: &str = "terminal/bash-integration.sh";
/// 仅供 Bash 启动脚本读取并随即清除的脱敏历史载荷。
pub const ENV_TERMINAL_HISTORY: &str = "STABLEDGE_TERMINAL_HISTORY_B64";
/// macOS / Linux：Bash 启动脚本据此静默切换工作目录并随即清除（M7，不往 PTY 写 `cd` 行）。
pub const ENV_TERMINAL_CWD: &str = "STABLEDGE_TERMINAL_CWD";
/// Git Bash / MSYS2 的 /etc/profile 认这个变量：设了就留在启动目录，不在登录时 `cd "$HOME"`。
/// 其它 bash 不认，设了也无影响。
pub const ENV_CHERE_INVOKING: &str = "CHERE_INVOKING";
pub const CHERE_INVOKING_KEEP_CWD: &str = "1";
/// 非空时 Bash 启动脚本去掉 `HISTFILE`：这个终端不读也不写用户的历史文件；同时去掉用户启动文件里
/// 让部分命令不进历史的设置，保证每条命令跑完都报结束。脚本读完随即清除。
pub const ENV_TERMINAL_HISTORY_FILE_OFF: &str = "STABLEDGE_TERMINAL_HISTORY_FILE_OFF";
/// [`ENV_TERMINAL_HISTORY_FILE_OFF`] 的取值（脚本只看是否非空）。
pub const TERMINAL_HISTORY_FILE_OFF_VALUE: &str = "1";
/// 普通 wait 循环单次通知等待片段。
pub const WAIT_NOTIFY_SLICE_MS: u64 = 250;
/// Session 列表中的初始命令预览上限。
pub const COMMAND_PREVIEW_MAX_CHARS: usize = 200;
/// PowerShell 5.1 错误记录（NormalView）的属性行，去掉行首空白后以它开头。是属性名，
/// 中文系统上也不翻译（本机 5.1 实测）。oneshot 退出码为 0 时 stderr 出现它即判疑似失败。
pub const POWERSHELL_ERROR_RECORD_MARKER: &str = "+ FullyQualifiedErrorId";
/// 原生程序写 stderr 时 5.1 把每行包成的错误记录 id：程序本身未必失败，含它的行不计入。
pub const POWERSHELL_NATIVE_STDERR_ERROR_ID: &str = "NativeCommandError";
