//! panic hook 安装入口（P7-7 PR-F 拆分）。
//!
//! 把"build_report → redact → write_report_in"三件事串成 `set_hook` 内
//! 的 closure。同时给出 [`config_dir`] / [`crash_dir`] 的公式，与
//! `state::initialize_with_config_dir` 保持锁值一致。

use std::path::PathBuf;

use crate::security::redaction::redact_sensitive;

use super::io::write_report_in;
use super::paths;
use super::report::build_report;

/// `tracing` 与 `eprintln!` 标识符；保持唯一前缀以便日志聚合。
pub const LOG_TARGET: &str = "stabledge::crash";

/// host config 根：与 `state::initialize` 同取 `storage::data_root`（含 e2e 覆盖）。
pub fn config_dir() -> PathBuf {
    crate::storage::data_root::config_dir()
}

/// crash 文件落盘根目录：`<config_dir>/logs/crash`。
pub fn crash_dir() -> PathBuf {
    config_dir().join(paths::LOGS).join(paths::CRASH)
}

/// 安装全局 panic hook（生产入口）。
///
/// 调用方约束：
/// 1. **只在 `run()` 入口最早期调一次**——`std::panic::set_hook` 是全局
///    替换，多次调用会丢上一次的 hook 链。
/// 2. 必须在 `tracing_subscriber::fmt().init()` 之后，让 hook 内部的
///    诊断输出可以走同一条 logging pipeline；同时必须在
///    `tauri::Builder::default()` 之前，确保 setup-phase 同步 panic
///    （包括 `AppState::initialize` 内部的"非 Tokio 上下文 spawn" 类
///    回归）也能被本 hook 捕获。
pub fn install_panic_hook() {
    install_panic_hook_with_dir(crash_dir());
}

/// 安装 panic hook 到指定目录（测试 / 子进程入口）。
///
/// 抽出 dir 参数是为了让"真正触发 set_hook"的子进程冒烟测试可以指向
/// `tempdir()`，避免在用户真正的 config_dir 里污染 crash 文件。生产路径
/// 始终通过 [`install_panic_hook`] 走 [`crash_dir`] 默认公式。
pub fn install_panic_hook_with_dir(dir: PathBuf) {
    std::panic::set_hook(Box::new(move |info| {
        // best-effort，整段不允许向上传播 panic / 抛错。
        let report = build_report(info);
        let redacted = redact_sensitive(&report);
        match write_report_in(&dir, &redacted) {
            Ok(path) => {
                // 同时落 stderr，方便用户在 `tauri dev` 终端直接看到崩溃路径。
                eprintln!("[{LOG_TARGET}] host panic captured to {}", path.display());
            }
            Err(e) => {
                eprintln!(
                    "[{LOG_TARGET}] failed to write crash report to {}: {e}",
                    dir.display()
                );
                // 写盘失败时把脱敏后的报告打到 stderr 兜底，避免现场彻底丢失。
                eprintln!("{redacted}");
            }
        }
        // 退出原因：在 crash 报告之后追加一条 panic 事件（会话未开始时跳过）。
        super::panic_record::write_from_hook(info);
    }));
}

/// 开发期受控 panic 入口。
///
/// debug 编译下读 `STABLEDGE_DEV_PANIC` 环境变量；非空即触发 panic，
/// 让 hook 真实落盘一份 crash 文件，用于手工验收。release 编译下退化
/// 为 no-op（见 `crash/mod.rs` 模块级注释 §"开发期受控 panic"）。
#[cfg(debug_assertions)]
pub fn maybe_trigger_dev_panic() {
    if let Ok(reason) = std::env::var("STABLEDGE_DEV_PANIC") {
        if !reason.is_empty() {
            panic!("[STABLEDGE_DEV_PANIC] {reason}");
        }
    }
}

/// release 编译退化版本：恒等于 no-op，确保生产二进制不可能因为环境变量
/// 被误触。
#[cfg(not(debug_assertions))]
pub fn maybe_trigger_dev_panic() {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn crash_dir_uses_logs_then_crash_segments() {
        let cfg = config_dir();
        let cd = crash_dir();
        let suffix: PathBuf = [paths::LOGS, paths::CRASH].iter().collect();
        assert_eq!(cd, cfg.join(&suffix));
        assert!(cd.ends_with(suffix));
    }

    /// release 编译下 `maybe_trigger_dev_panic` 必须是 no-op：调用时不读
    /// 任何环境变量、不 panic。debug 编译下走 env-var gate，**默认未设置**
    /// 时也是 no-op；这里恢复 env 以避免污染并行测试。
    #[test]
    fn maybe_trigger_dev_panic_is_noop_without_env_var() {
        let prev = std::env::var("STABLEDGE_DEV_PANIC").ok();
        // SAFETY: process-global env mutation in tests; only valid because
        // this test does not run in parallel with anything else that reads
        // STABLEDGE_DEV_PANIC—such consumers don't exist in this crate.
        unsafe {
            std::env::remove_var("STABLEDGE_DEV_PANIC");
        }
        maybe_trigger_dev_panic();
        if let Some(v) = prev {
            unsafe {
                std::env::set_var("STABLEDGE_DEV_PANIC", v);
            }
        }
    }
}
