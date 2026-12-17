//! P3-3 宿主 Panic 捕获 & 本地 crash 文件落盘（P7-7 PR-F 拆分）。
//!
//! ## 目标
//!
//! 当宿主进程任意线程 panic 时（包括 `setup` 同步路径、Tokio 后台任务、
//! Tauri runtime 自身），把"最小可诊断上下文"原子化写入：
//!
//! ```text
//! <config_dir>/logs/crash/host-panic-<UTC stamp>.log
//! ```
//!
//! 以便用户在二次启动后可以从已知路径捞文件交给开发者排错。本切片**只**
//! 负责本地落盘；滚动 / 切片 / 压缩 / 自动上报全部归 P5（可观测性）。
//!
//! ## 子模块拆分（P7-7 PR-F）
//!
//! - [`paths`]：路径段名与文件名前缀常量真源。
//! - [`lifecycle`]：sidecar lifecycle 全局快照（`record_lifecycle` /
//!   `current_lifecycle` / `TEST_LIFECYCLE_MUTEX`）。
//! - [`report`]：报告渲染（`ReportContext` / `render_report` /
//!   `build_report` / `panic_payload_string`）。
//! - [`io`]：原子落盘（`CRASH_FILE_SEQUENCE` / `write_report_in`）。
//! - [`hook`]：`install_panic_hook` / `maybe_trigger_dev_panic` /
//!   `config_dir` / `crash_dir`。
//! - `exit_*` / [`session`] / [`panic_record`]：退出原因落盘（`<logs>/exit-history.jsonl`
//!   与会话标记 `session.json`）；panic 时由既有 hook 在写完 crash 报告后追加一条事件。
//!
//! 公共 API 的短路径（`crash::install_panic_hook` / `crash::record_lifecycle`
//! / `crash::config_dir` / `crash::paths::*`）保持与拆分前完全一致——
//! `lib.rs` / `state::lifecycle` / `observability` / `state::module_invariants`
//! 现有调用站点零改动。
//!
//! ## 路径常量
//!
//! `<config_dir>` 与 [`crate::state::AppState`] 的初始化保持同一公式：
//! `dirs::config_dir().unwrap_or(".").join("StablEdge")`。子段 `logs` /
//! `crash` 与文件名前缀 / 扩展名集中在 [`paths`]，满足
//! `docs/工程化落地标准.md §2.5` "常量与魔法值硬约束"——以后整体目录段
//! 改名只需要动这里，不允许在业务代码里写裸字面量。
//!
//! `paths::PRODUCT_DIR` 与 `state::initialize_with_config_dir` 里的字面量
//! `"StablEdge"` 当前**刻意**不耦合：state 那边发生在 AppState 之内，本
//! 模块发生在 panic hook（早于 AppState）里，二者没有可共享的上游常量
//! 容器；锁值由本模块的 `paths_lock_values` 单测和 state 侧的同名锁值
//! 测试**双向**验证。后续如果出现"路径布局演进"的统一上游入口，再统一
//! 收口（届时本注释作为迁移依据）。
//!
//! ## 上下文字段
//!
//! 每份报告包含：
//!
//! - `timestamp`：UTC ISO 8601 毫秒精度；
//! - `version`：`env!("CARGO_PKG_VERSION")`，与 `Cargo.toml` 的 package 版本对齐；
//! - `os` / `arch` / `family`：`std::env::consts::*`；
//! - `thread`：`std::thread::current().name()`，匿名线程兜底为 `thread_<id>`；
//! - `location`：panic 触发的 `file:line:col`，缺失时写 `<unknown>`；
//! - `lifecycle`：[`crate::state::SidecarLifecycle`] 的 JSON 快照，
//!   best-effort 全局缓存；
//! - `payload`：panic payload（&str / String），其它类型兜底为
//!   `<non-string panic payload>`；
//! - `backtrace`：`std::backtrace::Backtrace::capture()`，受 `RUST_BACKTRACE`
//!   环境变量控制；未启用时 `Display` 输出 "disabled" 信息，仍写入便于诊断
//!   "未来用户开 RUST_BACKTRACE 重启即可拿到 stack" 的可操作建议。
//!
//! ## 脱敏
//!
//! 整份报告（含 backtrace 文本和 panic payload）在写盘前调用
//! [`crate::security::redaction::redact_sensitive`]，命中
//! `Bearer xxx` / `?access_token=xxx` / `api_key=xxx` / 邮箱 /
//! `sk-xxx` 等 P2-5 凭据形态时全部替换为 `[REDACTED]` /
//! `[EMAIL_REDACTED]`。
//!
//! ## 生命周期快照
//!
//! 单点全局缓存：[`record_lifecycle`] 在 `state::emit_sidecar_ready` /
//! `state::emit_sidecar_failed` 里同步推进；panic hook 用 `try_read` 不
//! 等待，读不到锁时 fallback `Unknown`。这样 hook 永远不会因为锁竞争被
//! 卡住，也不会反向影响业务路径。
//!
//! ## 开发期受控 panic
//!
//! [`maybe_trigger_dev_panic`] 仅在 `cfg(debug_assertions)` 编译时具备
//! 触发能力——读 `STABLEDGE_DEV_PANIC` 环境变量，非空即 panic。release
//! build 下函数体退化为 no-op，**不**新增 IPC command、**不**接入
//! capability、**不**新增前端按钮，确保生产二进制不会因为环境变量被
//! 误触。
//!
//! ## 测试边界
//!
//! `std::panic::set_hook` 是全局且不可逆（`take_hook` 后无法精确恢复
//! 原有 hook 链）；并行 `cargo test` 共享同一 panic hook，因此本模块只
//! 单测纯函数：报告渲染、文件名格式、目录段锁值、redaction 串联。真正
//! 触发 hook 的端到端验收靠 [`maybe_trigger_dev_panic`] 在 `cargo run`
//! / `tauri dev` 下手工执行 + 本模块下方的子进程冒烟测试，对应步骤
//! 记录在 `docs/执行记录.md`。
//!
//! ## 与工程化标准的边界声明
//!
//! `docs/工程化落地标准.md §4.2` 与 `§6.2` 要求 panic 报告"包含时间、
//! 版本、平台、最近 200 行日志"。本模块**部分实现**：时间 / 版本 / 平台 /
//! 线程 / 位置 / lifecycle / payload / backtrace 全部到位；"最近 200 行
//! 日志"由 [`crate::observability::recent_log_lines`] 在
//! [`report::build_report`] 里取入。

pub mod exit_constants;
pub mod exit_record;
pub mod paths;

mod exit_store;
mod hook;
mod io;
mod lifecycle;
mod panic_record;
mod report;
mod session;

// 公共 API 重导出。lib.rs / observability / state::lifecycle 等只通过
// `crash::*` 短路径消费，子模块本身保持 `mod` 私有以避免越级引用。
pub use exit_record::{ExitReason, LastExitStatus};
pub use hook::{config_dir, install_panic_hook, maybe_trigger_dev_panic};
pub use lifecycle::record_lifecycle;
// 退出原因记录（`<logs>/exit-history.jsonl` + `session.json`），见 `session` 模块注释。
#[cfg(feature = "gui")]
pub use session::exit_intent;
pub use session::{
    begin_session, end_session, last_exit_status, note_main_page_load_started, record_event,
    record_session_end, set_exit_intent,
};

// crate 内消费（仅测试时 re-export）：`state::lifecycle` 的不变量回归
// 测试通过 `crate::crash::current_lifecycle` 与
// `crate::crash::TEST_LIFECYCLE_MUTEX` 验证"业务生命周期写 → crash
// 全局缓存同步"。生产路径不读 `current_lifecycle`（panic hook 内
// 走 `lifecycle::current_lifecycle` 模块内私有访问），所以本 re-export
// 包在 `cfg(test)` 内避免 lib build 报 unused。
#[cfg(test)]
pub(crate) use lifecycle::{current_lifecycle, TEST_LIFECYCLE_MUTEX};
// `app_lifecycle::startup_steps` 的用例在临时目录里复现会话标记落盘，不碰进程级上下文。
#[cfg(test)]
pub(crate) use session::begin_session_files_in;

#[cfg(test)]
mod tests {
    use super::hook::install_panic_hook_with_dir;
    use super::paths;
    use std::path::PathBuf;
    use tempfile::tempdir;

    /// 子进程冒烟：真正触发 `set_hook` 的端到端验证。
    ///
    /// 设计：测试入口本身既是"父"也可能是"子"——通过
    /// `STABLEDGE_CRASH_TEST_DIR` 环境变量分流：
    /// - 父：spawn 一个新的当前可执行（=本测试 binary），对子设置
    ///   `STABLEDGE_CRASH_TEST_DIR=<tempdir>`，并以 `--exact` 把子限定为只
    ///   跑这条测试。父侧不触发 panic，进入下面的"父分支"做断言。
    /// - 子：检测到 env 后立刻调 [`install_panic_hook_with_dir`] 重定向
    ///   crash 输出到父给的 tempdir，**故意**触发包含凭据形态的 panic
    ///   payload；hook 写完文件，子继续走 cargo test 的默认 unwind 路径，
    ///   该测试条目以 FAILED 退出（exit code 101）。
    ///
    /// 父侧断言：
    /// 1. 子进程退出码非零（panic 真的触发了）；
    /// 2. tempdir 下出现至少一个 `host-panic-*.log` 文件；
    /// 3. 文件内容**已脱敏**：原 payload 里的 Bearer token / `?access_token=`
    ///    / `api_key=` / `email` 全部不复存在。
    ///
    /// 这条测试不污染父进程 hook，因为 hook 的 `set_hook` 只发生在子里；
    /// 也不污染并行 cargo test，因为父对子用 `--test-threads=1` + `--exact`。
    ///
    /// **注意**：`--exact` 参数中的测试路径 `crash::tests::...` 与本
    /// 测试在源码树中的位置（`crash/mod.rs::tests`）保持一致；P7-7
    /// PR-F 拆分时把这条端到端测试**留在** `mod.rs` 而非搬到子模块，
    /// 正是为了让 `--exact` 路径字符串不变。
    #[test]
    fn crash_hook_writes_redacted_report_to_disk() {
        const ENV_DIR: &str = "STABLEDGE_CRASH_TEST_DIR";

        if let Ok(dir_str) = std::env::var(ENV_DIR) {
            // child branch
            let dir = PathBuf::from(dir_str);
            install_panic_hook_with_dir(dir);
            panic!(
                "boom Bearer abc.def.ghijklmn token=secret-rotation alice@example.com sk-1234567890abcdefghij"
            );
        }

        // parent branch
        let tmp = tempdir().expect("tempdir");
        let exe = std::env::current_exe().expect("current_exe");

        let mut cmd = std::process::Command::new(&exe);
        cmd.args([
            "--exact",
            "crash::tests::crash_hook_writes_redacted_report_to_disk",
            "--test-threads=1",
            "--nocapture",
        ])
        .env(ENV_DIR, tmp.path());
        crate::process::no_window::apply_std(&mut cmd);
        let output = cmd.output().expect("spawn child test");

        assert!(
            !output.status.success(),
            "child must fail because the hook panic propagates after writing crash file; \
             stdout={} stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        );

        // 找到子写下的 crash 文件
        let entries: Vec<PathBuf> = std::fs::read_dir(tmp.path())
            .expect("read tempdir")
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
                    n.starts_with(paths::HOST_PANIC_PREFIX)
                        && n.ends_with(&format!(".{}", paths::LOG_EXTENSION))
                })
            })
            .collect();
        assert!(
            !entries.is_empty(),
            "child should have written at least one host-panic-*.log; \
             tempdir contents: {:?}",
            std::fs::read_dir(tmp.path()).ok().map(|it| it
                .filter_map(|e| e.ok().map(|e| e.file_name()))
                .collect::<Vec<_>>())
        );

        let body = std::fs::read_to_string(&entries[0]).expect("read crash file");

        // 凭据形态原文不应出现
        assert!(
            !body.contains("abc.def.ghijklmn"),
            "Bearer token leaked into crash file: {body}"
        );
        assert!(
            !body.contains("secret-rotation"),
            "kv token leaked into crash file: {body}"
        );
        assert!(
            !body.contains("alice@example.com"),
            "email leaked into crash file: {body}"
        );
        assert!(
            !body.contains("sk-1234567890abcdefghij"),
            "raw api key leaked into crash file: {body}"
        );

        // 脱敏 sentinel 应出现
        assert!(body.contains("Bearer [REDACTED]"));
        assert!(body.contains("token=[REDACTED]"));
        assert!(body.contains("[EMAIL_REDACTED]"));

        // 报告骨架字段应出现（最小可诊断上下文）
        assert!(body.contains("==== StablEdge host panic ===="));
        assert!(body.contains("timestamp:"));
        assert!(body.contains("version:"));
        assert!(body.contains("os:"));
        assert!(body.contains("arch:"));
        assert!(body.contains("family:"));
        assert!(body.contains("thread:"));
        assert!(body.contains("location:"));
        assert!(body.contains("lifecycle:"));
        assert!(body.contains("payload:"));
        assert!(body.contains("backtrace:"));
    }
}
