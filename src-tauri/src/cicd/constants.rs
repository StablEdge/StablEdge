//! `cicd` 域字面量（单一来源，零魔法值）。平台接口路径模板放在 `github.rs` / `gitlab.rs` 顶部。

use std::time::Duration;

/// 存储域（`<user_root>/cicd/`，目录段见 `state::paths::CICD`）中的文件。
pub const BINDINGS_FILE: &str = "bindings.json";
pub const TRACKED_FILE: &str = "tracked_runs.json";
/// CI/CD 专属对话与所绑仓库（`conversations.rs`）。
pub const CONVERSATIONS_FILE: &str = "conversations.json";
/// 存储格式版本。
pub const STORE_VERSION: u32 = 1;

/// 有活跃运行时的轮询间隔；无活跃运行时 tracker 休眠，直到有新的跟踪请求。
pub const POLL_INTERVAL: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 15 });
/// 推送 / 触发后等待平台创建运行的时长；超时仍无运行记为「未触发」。
pub const DISCOVER_WINDOW: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 120 });
/// 单个跟踪项最长跟踪时长，超过后停止轮询（运行仍可手动刷新）。
pub const TRACK_MAX_AGE: Duration = Duration::from_secs(6 * 60 * 60);
/// 最多同时跟踪的运行数（防止异常情况下无限增长）。
pub const TRACK_MAX_ENTRIES: usize = 64;

/// 平台运行 / 任务 / 产物 ID 的最大位数（纯数字）。
pub const ID_MAX_LEN: usize = 20;

/// 列表接口每页条数。
pub const PAGE_SIZE: &str = "30";
/// 一次运行最多展示的任务 / 产物数（各平台第一页）。
pub const JOBS_PAGE_SIZE: &str = "100";

/// 日志：只取尾部字节数。
pub const LOG_TAIL_BYTES: usize = 64 * 1024;
/// 下载整份日志时的上限（超过只保留尾部）。
pub const LOG_FETCH_MAX_BYTES: usize = 8 * 1024 * 1024;
/// 日志里能解析出的「文件:行」最多返回条数。
pub const LOG_FILE_REFS_MAX: usize = 50;
/// 命中错误关键字时，向上 / 向下保留的上下文行数。
pub const LOG_CONTEXT_LINES: usize = 6;
/// 错误关键字（小写比较）。
pub const LOG_ERROR_MARKERS: &[&str] = &["error", "failed", "failure", "panicked", "exception"];

/// 产物：单个文件大小上限、保留最近多少次运行的下载目录。
pub const ARTIFACT_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const ARTIFACT_KEEP_RUNS: usize = 10;
/// 产物下载目录：`<下载目录>/StablEdge/cicd/<仓库>/<运行号>/`。
pub const DOWNLOAD_APP_DIR: &str = "StablEdge";
pub const DOWNLOAD_CICD_DIR: &str = "cicd";
/// 下载中的临时文件后缀。
pub const PARTIAL_SUFFIX: &str = ".part";
/// 产物下载与日志下载的总超时（大文件）。
pub const TRANSFER_TIMEOUT: Duration = Duration::from_secs(60 * 60);

/// 本地 CI 配置位置。
pub const GITHUB_WORKFLOWS_DIR: &str = ".github/workflows";
pub const GITLAB_CI_FILE: &str = ".gitlab-ci.yml";
pub const YAML_EXTENSIONS: &[&str] = &["yml", "yaml"];
/// 单个 CI 配置文件读取上限。
pub const CONFIG_MAX_BYTES: u64 = 512 * 1024;

/// 会使用付费 / 高倍率机器的 `runs-on` / `tags` 关键字（小写子串匹配）。
pub const COSTLY_RUNNER_MARKERS: &[&str] = &["macos", "mac-", "xlarge", "gpu"];

/// GitHub dispatch 后匹配 run 时，允许平台时钟与本地的偏差（秒）。
pub const DISPATCH_CLOCK_SKEW_SECS: i64 = 30;

/// Agent 工具（`/secure/cicd`）：每个对话在本次应用运行期内最多的写操作次数
/// （运行 / 重跑 / 取消 / 下载，失败的不计）。
pub const AGENT_RUN_LIMIT_PER_THREAD: usize = 10;
/// Agent 工具读日志时的片段上限（比界面小，省上下文）。
pub const LOG_AGENT_MAX_BYTES: usize = 16 * 1024;
/// Agent 工具列最近运行时最多返回条数。
pub const AGENT_RUNS_MAX: usize = 10;
/// CI/CD 对话每轮上下文（方案 §13.2）：同一仓库在此时间内复用上一次取数。
pub const CONTEXT_TTL: Duration = Duration::from_secs(30);
/// 每轮上下文取数的总时限；超时只带错误码，不阻塞发送。
pub const CONTEXT_TIMEOUT: Duration = Duration::from_secs(4);
/// 每轮上下文里列出的最近运行条数。
pub const CONTEXT_RECENT_RUNS: usize = 5;
/// 每轮上下文里失败任务日志片段的上限（比工具调用小，常驻每轮）。
pub const CONTEXT_LOG_MAX_BYTES: usize = 4 * 1024;

/// 密钥环境变量列表里代码托管令牌预置条目的来源标记（方案 §13.3）。
pub const TOKEN_ENV_SOURCE: &str = "forge";
/// GitHub 令牌对应的变量名与主机。
pub const GH_TOKEN_ENV: &str = "GH_TOKEN";
pub const GITHUB_DEFAULT_HOST: &str = "github.com";
/// GitLab 令牌对应的变量名；主机在 CI/CD 对话里取所绑仓库的远端，否则为默认主机。
pub const GITLAB_TOKEN_ENV: &str = "GITLAB_TOKEN";
pub const GITLAB_DEFAULT_HOST: &str = "gitlab.com";
/// 没连账号时提示里的平台名。
pub const GITHUB_LABEL: &str = "GitHub";
pub const GITLAB_LABEL: &str = "GitLab";

/// 下载进度事件的最小间隔字节数（避免事件风暴）。
pub const PROGRESS_STEP_BYTES: u64 = 512 * 1024;

/// 日志 target。
pub const LOG_TARGET: &str = "cicd";
