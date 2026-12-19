//! P5 observability helpers shared by startup, diagnostics, and crash reports.

pub mod frontend_log;
pub(crate) mod host_log;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use chrono::SecondsFormat;
use serde::Serialize;
use specta::Type;
use tracing_subscriber::EnvFilter;

use crate::crash;

const RECENT_LOG_LIMIT: usize = 200;

static RECENT_LOGS: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();
/// **P5 评审深修**：startup 失败状态的进程级真相源。
///
/// 早期实现尝试用 `WebviewWindow::eval` 在 setup 阶段把引导 HTML 注入主窗口，
/// 但 setup 回调返回 `Ok` 后 Tauri 仍然会触发正常前端导航——`eval` 注入与
/// 后续 `index.html` 加载存在不可控的时序竞争（页面替换时 React 还会去
/// 找 `#root` 并抛错）。改造为：
///
/// - Host 把失败信息写入 `STARTUP_FAILURE`（一次性锁，避免覆盖首条 fatal）；
/// - 失败仍然继续走 `setup -> Ok(())` 让 WebView 正常加载；
/// - 暴露一个**不依赖 `AppState`** 的 Tauri 命令（见 `commands::diagnostics`），
///   让 React 在挂载第一帧之前查询并切换到失败页。
///
/// AppState 初始化失败时，依赖 AppState 的命令不可用是预期行为——本入口必
/// 须保持不依赖 AppState，否则失败页本身会陷入"无法读取失败状态"的死循环。
static STARTUP_FAILURE: OnceLock<StartupFailure> = OnceLock::new();

fn recent_logs_cell() -> &'static Mutex<VecDeque<String>> {
    RECENT_LOGS.get_or_init(|| Mutex::new(VecDeque::with_capacity(RECENT_LOG_LIMIT)))
}

pub fn logs_dir() -> PathBuf {
    // `crash::config_dir` 取 `storage::data_root`，e2e 覆盖时日志跟着落进临时目录。
    crash::config_dir().join(crash::paths::LOGS)
}

/// 模型请求记录目录；容量上限由 sidecar 写入点维护（`capture_retention.py`）。
pub fn llm_captures_dir() -> PathBuf {
    logs_dir().join(crash::paths::LLM_CAPTURES)
}

fn push_recent_log(line: impl Into<String>) {
    let line = line.into();
    if line.trim().is_empty() {
        return;
    }
    if let Ok(mut guard) = recent_logs_cell().lock() {
        if guard.len() >= RECENT_LOG_LIMIT {
            guard.pop_front();
        }
        guard.push_back(line);
    }
}

pub fn recent_log_lines() -> Vec<String> {
    recent_logs_cell()
        .lock()
        .map(|guard| guard.iter().cloned().collect())
        .unwrap_or_default()
}

/// 宿主日志放行的 target 清单。
///
/// [`host_log_filter`] 先给全局 INFO 兜底，自定义 target 的 info/warn/error 不登记也
/// 能落盘；但 **debug 只放行这里登记过的 target**。按模块路径打的日志归在
/// `agent_desktop` 下，代码里另有大量 `tracing::*!(target: "...")` 用的是自定义 target。
///
/// 这个坑踩过两次：`frontend_dev` 是第一次（日志桥形同虚设），第二次是后来陆续新增
/// 的一批自定义 target 全没补进来，`desktop_notification` 的失败原因因此完全查不到，
/// 排查通知不弹窗时只能靠读代码倒推。所以新增自定义 target 必须同步登记到这里，
/// [`tests::custom_log_targets_are_all_whitelisted`] 会扫源码兜底。
///
/// 匹配是前缀式的（`meta.target().starts_with(directive_target)`），`stabledge` 一条
/// 即可覆盖整个 `stabledge::*` 族；裸 target 仍逐个列出，好和源码里的字面量对得上。
///
/// 本 crate 模块路径（`agent_desktop`）不在这里：它按 [`CRATE_LOG_DIRECTIVE`] 只在 debug 构建放行
/// DEBUG（发布版按 DEBUG 落盘时 sidecar 每行 stdout 都会进 host.log，约一天写满 5MB）。
const LOG_TARGET_DIRECTIVES: &[&str] = &[
    "agent_output=debug",
    "ai_runtime=debug",
    // 0.4.6 domode 新增（语音转写 / 语音输入 / xlsx / 插件激活 / 对话访问范围）。
    "asr_client=debug",
    "media_transcribe=debug",
    "office_xlsx=debug",
    "plugin_activation=debug",
    "thread_access_scope=debug",
    "voice_input=debug",
    "desktop_notification=debug",
    "edit_cache=debug",
    // 前端 dev 日志桥（`app_dev_log`）落在独立 target 上。
    "frontend_dev=info",
    "git_bin=debug",
    "git_ops=debug",
    "git_status=debug",
    "global_worker=debug",
    // 0.4.5 起 domode 新增的自定义 target（mac 分支的白名单门禁扫出来的）。
    "issues::intake=debug",
    "mobile_safety=debug",
    "security::search=debug",
    "thread_safety=debug",
    "office_version=debug",
    "office_worker=debug",
    "plugin_i18n=debug",
    "stabledge=debug",
    "window=debug",
    "window_backdrop=debug",
    "window_form=debug",
];

/// 宿主日志过滤器：全局 INFO 兜底，再叠加 [`LOG_TARGET_DIRECTIVES`] 的细粒度指令。
fn host_log_filter() -> EnvFilter {
    LOG_TARGET_DIRECTIVES.iter().fold(
        crate::mcp::client::http::quiet_transport_logs(EnvFilter::from_default_env())
            .add_directive(tracing::level_filters::LevelFilter::INFO.into())
            .add_directive(CRATE_LOG_DIRECTIVE.parse().unwrap())
            // 前端 warn / error 落盘（`app_frontend_log`），发布版同样需要。前端链路取证
            // （`frontend_log::FRONTEND_TRACE_TARGET`）故意不加指令：走上面的 INFO 兜底，
            // 这样 `RUST_LOG=renderer_trace=debug` 能放开 debug（同 target 指令会覆盖环境变量）。
            // 指令按 target 前缀匹配，取证 target 因此不能以 `frontend` 开头，否则会被这条 warn 吞掉。
            .add_directive(
                format!("{}=warn", frontend_log::FRONTEND_LOG_TARGET)
                    .parse()
                    .unwrap(),
            ),
        |filter, directive| {
            filter.add_directive(
                directive
                    .parse()
                    .expect("log target directive must be valid"),
            )
        },
    )
}

#[cfg(debug_assertions)]
const CRATE_LOG_DIRECTIVE: &str = "agent_desktop=debug";
#[cfg(not(debug_assertions))]
const CRATE_LOG_DIRECTIVE: &str = "agent_desktop=info";

pub fn init_host_logging() {
    host_log::start(logs_dir());
    tracing_subscriber::fmt()
        .with_writer(host_log::HostLogMakeWriter)
        .with_env_filter(host_log_filter())
        .init();
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticTier {
    Fatal,
    Warn,
}

impl DiagnosticTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fatal => "fatal",
            Self::Warn => "warn",
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct DiagnosticRecord {
    pub timestamp: String,
    pub code: String,
    pub message: String,
    pub tier: DiagnosticTier,
    pub source: String,
}

pub fn record_structured(
    code: impl Into<String>,
    message: impl Into<String>,
    tier: DiagnosticTier,
    source: impl Into<String>,
) -> DiagnosticRecord {
    let record = DiagnosticRecord {
        timestamp: chrono::Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
        code: code.into(),
        message: message.into(),
        tier,
        source: source.into(),
    };
    push_recent_log(format!(
        "code={} tier={} source={} message={}",
        record.code,
        record.tier.as_str(),
        record.source,
        record.message
    ));
    record
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct StartupFailure {
    pub code: String,
    pub message: String,
    pub tier: DiagnosticTier,
    pub playbook_section: Option<String>,
    pub user_action: String,
}

/// 读取已记录的 startup failure 快照（若有）。
///
/// **不依赖 `AppState`**：调用方包括 `commands::diagnostics::startup_failure_get`，
/// 必须在 AppState 初始化失败时也能返回结构化失败信息。
pub fn startup_failure_snapshot() -> Option<StartupFailure> {
    STARTUP_FAILURE.get().cloned()
}

impl StartupFailure {
    pub fn from_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        let code = code.into();
        let message = message.into();
        let (playbook_section, user_action) = startup_playbook(&code);
        Self {
            code,
            message,
            tier: DiagnosticTier::Fatal,
            playbook_section: playbook_section.map(str::to_string),
            user_action: user_action.to_string(),
        }
    }
}

pub fn classify_startup_error(message: &str) -> StartupFailure {
    for code in [
        "SCOPE_PATH_MIGRATION_FAILED",
        "UI_PREF_SCHEMA_MIGRATION_FAILED",
        "STORAGE_SCHEMA_TOO_NEW",
        "STORAGE_SCHEMA_UNREADABLE",
        "STORAGE_FORMAT_TOO_NEW",
        "STORAGE_INTEGRITY_CHECK_FAILED",
        "RESOURCE_SIDECAR_BINARY_MISSING",
    ] {
        if message.contains(code) {
            return StartupFailure::from_code(code, message);
        }
    }
    StartupFailure::from_code("STARTUP_FAILED", message)
}

fn startup_playbook(code: &str) -> (Option<&'static str>, &'static str) {
    match code {
        "SCOPE_PATH_MIGRATION_FAILED" => (
            Some("data-lifecycle.md §6.1"),
            "关闭可能占用配置目录的程序，按 playbook 检查旧路径与新路径是否同时存在；不要直接删除整个配置目录。",
        ),
        "UI_PREF_SCHEMA_MIGRATION_FAILED" => (
            Some("data-lifecycle.md §6.2"),
            "关闭应用后将 ui_prefs.db 重命名为 ui_prefs.db.bak，再重新启动。",
        ),
        "STORAGE_SCHEMA_TOO_NEW" | "STORAGE_FORMAT_TOO_NEW" => (
            Some("data-lifecycle.md §6.4"),
            "检测到数据由更高版本写入。请重新安装该版本或更高版本；不要删除、覆盖或手工降级数据库。",
        ),
        "STORAGE_SCHEMA_UNREADABLE" | "STORAGE_INTEGRITY_CHECK_FAILED" => (
            Some("data-lifecycle.md §6.4"),
            "保留当前数据目录并按数据生命周期 playbook 执行只读诊断或数据找回；不要创建空目录覆盖。",
        ),
        "RESOURCE_SIDECAR_BINARY_MISSING" => (
            Some("data-lifecycle.md §6.3"),
            "重新下载或重新安装应用，并确认安全软件没有隔离 sidecar 二进制。",
        ),
        _ => (
            Some("data-lifecycle.md §6"),
            "保留错误码与 message，连同日志提交支持渠道。",
        ),
    }
}

/// 把 startup 失败注册到进程级真相源；后续 `setup` 回调可以正常返回 `Ok(())`，
/// WebView 正常加载，前端通过 [`crate::commands::diagnostics::startup_failure_get`]
/// 拉取该快照并渲染失败页。
///
/// 多次调用只保留**首条 fatal**（`OnceLock::set` 失败即丢弃后续记录），与
/// `tracing::error!` 配合记录每条候选失败仍可在日志中追溯顺序。
pub fn record_startup_failure(failure: &StartupFailure) {
    record_structured(&failure.code, &failure.message, failure.tier, "host.setup");
    if STARTUP_FAILURE.set(failure.clone()).is_err() {
        tracing::warn!(
            target: "stabledge::observability",
            code = %failure.code,
            "startup failure already recorded; later candidate ignored"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use std::path::PathBuf;

    /// 测试级互斥锁：`RECENT_LOGS` 是进程级 `OnceLock`，
    /// `cargo test` 默认并发跑同一进程下的测试。任何会写入该缓冲的测试
    /// 必须串行通过本锁，否则会出现 `recent_log_buffer_keeps_last_200_lines`
    /// 期望 `[line-5..line-204]`、却被并发跑的 `record_structured` 多推一条
    /// 导致首元素被挤成 `line-6` 的污染（详见 P8 评审 p8d6-rust-flaky）。
    static BUFFER_TEST_LOCK: Mutex<()> = Mutex::new(());

    /// 仅测试可见：清空 recent log 缓冲，避免跨测试用例的
    /// 残留数据被下一个测试用例当成本测试自己推入的内容。生产路径不暴露
    /// 清空入口，避免业务逻辑误用。
    fn clear_recent_buffers_for_test() {
        if let Ok(mut guard) = recent_logs_cell().lock() {
            guard.clear();
        }
    }

    /// 扫全量源码，逐个核对 `tracing::*!(target: "...")` 里的自定义 target 都在
    /// [`LOG_TARGET_DIRECTIVES`] 里登记过。
    ///
    /// 为什么要扫源码而不是维护一份对照表：这条约束想防的恰恰是「新增 target 时忘了
    /// 补白名单」，人工对照表和白名单本身会一起忘。漏登记的后果是该 target 的日志被
    /// `EnvFilter` 整条丢弃且不报错，只有真去查日志时才会发现——`desktop_notification`
    /// 就是这么丢了半年。
    #[test]
    fn custom_log_targets_are_all_whitelisted() {
        // 拼接构造，否则这行自己会被下面的扫描当成一处 target 声明。
        const NEEDLE: &str = concat!("target", ": \"");

        let allowed: Vec<&str> = LOG_TARGET_DIRECTIVES
            .iter()
            .map(|directive| {
                directive
                    .split('=')
                    .next()
                    .expect("directive must contain a target")
            })
            .collect();

        let mut missing = BTreeSet::new();
        for source in collect_rust_sources() {
            let text = std::fs::read_to_string(&source).expect("source file must be readable");
            for fragment in text.split(NEEDLE).skip(1) {
                let Some((target, rest)) = fragment.split_once('"') else {
                    continue;
                };
                // 宏参数里 target 字面量后面一定跟逗号；结构体字段赋值（后接 `.to_owned()`）不算。
                if !rest.trim_start().starts_with(',') {
                    continue;
                }
                // 文档注释里的示例（`target: "..."`）也会被扫到，按字符集滤掉：真实
                // target 一律是 snake_case，可带 `::` 分段。
                if target.is_empty()
                    || !target.bytes().all(|b| {
                        b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b':'
                    })
                {
                    continue;
                }
                // `EnvFilter` 的 target 匹配是前缀式的，断言沿用同一规则。
                if !allowed.iter().any(|prefix| target.starts_with(prefix)) {
                    missing.insert(target.to_string());
                }
            }
        }

        assert!(
            missing.is_empty(),
            "这些自定义日志 target 没登记进 LOG_TARGET_DIRECTIVES，它们的 debug 日志会被 \
             EnvFilter 丢弃（INFO 兜底只保 info 及以上）：{missing:?}"
        );
    }

    /// 递归收集 `src/` 下的 `.rs`。
    fn collect_rust_sources() -> Vec<PathBuf> {
        let mut pending = vec![PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src")];
        let mut sources = Vec::new();
        while let Some(dir) = pending.pop() {
            let entries = std::fs::read_dir(&dir).expect("src directory must be readable");
            for entry in entries {
                let path = entry.expect("directory entry must be readable").path();
                if path.is_dir() {
                    pending.push(path);
                } else if path.extension().is_some_and(|ext| ext == "rs") {
                    sources.push(path);
                }
            }
        }
        sources
    }

    #[test]
    fn classify_startup_error_maps_playbook_sections() {
        let failure = classify_startup_error("SCOPE_PATH_MIGRATION_FAILED: both roots exist");
        assert_eq!(failure.code, "SCOPE_PATH_MIGRATION_FAILED");
        assert_eq!(
            failure.playbook_section.as_deref(),
            Some("data-lifecycle.md §6.1")
        );

        let failure = classify_startup_error("RESOURCE_SIDECAR_BINARY_MISSING: missing");
        assert_eq!(failure.code, "RESOURCE_SIDECAR_BINARY_MISSING");
        assert_eq!(
            failure.playbook_section.as_deref(),
            Some("data-lifecycle.md §6.3")
        );

        let failure = classify_startup_error("STORAGE_SCHEMA_TOO_NEW: user.primary_db observed=99");
        assert_eq!(failure.code, "STORAGE_SCHEMA_TOO_NEW");
        assert_eq!(
            failure.playbook_section.as_deref(),
            Some("data-lifecycle.md §6.4")
        );
    }

    #[test]
    fn recent_log_buffer_keeps_last_200_lines() {
        let _guard = BUFFER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        clear_recent_buffers_for_test();
        for i in 0..205 {
            push_recent_log(format!("line-{i}"));
        }
        let lines = recent_log_lines();
        assert_eq!(lines.len(), RECENT_LOG_LIMIT);
        assert_eq!(lines.first().map(String::as_str), Some("line-5"));
        assert_eq!(lines.last().map(String::as_str), Some("line-204"));
    }

    /// 自定义 `target:` 的 info/warn 必须能过滤器（crate debug 仅 debug 构建放行，测试即 debug 构建）；否则磨砂、资源检查这类专门补的
    /// 诊断在发布版里一行都不落盘（2026-09-14 磨砂"全透明"排障时才发现）。
    #[test]
    fn host_log_filter_admits_custom_targets_and_crate_debug() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use tracing_subscriber::layer::SubscriberExt;

        struct Count(Arc<AtomicUsize>);
        impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Count {
            fn on_event(
                &self,
                _event: &tracing::Event<'_>,
                _ctx: tracing_subscriber::layer::Context<'_, S>,
            ) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }

        let seen = Arc::new(AtomicUsize::new(0));
        let subscriber = tracing_subscriber::registry()
            .with(host_log_filter())
            .with(Count(seen.clone()));
        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(target: "window_backdrop", "custom target info");
            tracing::warn!(target: "stabledge::resource_check", "custom target warn");
            tracing::debug!("crate-path debug");
            tracing::debug!(target: "window_backdrop", "whitelisted custom target debug");
            // 连字符让它落在源码扫描测试的 snake_case 过滤之外，不被当作待登记 target。
            tracing::debug!(target: "unlisted-target", "unlisted custom target debug is dropped");
        });
        assert_eq!(seen.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn structured_records_land_in_recent_logs() {
        let _guard = BUFFER_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        clear_recent_buffers_for_test();
        let record = record_structured("TEST_CODE", "hello", DiagnosticTier::Warn, "test");
        assert_eq!(record.code, "TEST_CODE");
        assert!(recent_log_lines()
            .iter()
            .any(|l| l.contains("code=TEST_CODE") && l.contains("source=test")));
    }
}
