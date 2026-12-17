//! **P10-5b 评审收口（finding 2）**：E2E fake 模式下 abort 链路的宽限期工具。
//!
//! 本文件承载两个密切相关的纯逻辑契约，**只**在 `agent_send_message` SSE
//! 转发循环的 abort 分支中被使用，与 `state::stream_abort` slot / sidecar
//! `/cancel` 链路无直接耦合，因此从 [`super::stream`] 抽出独立成文件——既
//! 保持 stream.rs < 500 行硬护栏，也让 abort 宽限期的语义 / 时序证据 /
//! 单测形成一体化文档，未来再回看 abort 链路时只读这一个文件即可还原
//! "为什么是 2s 而不是 5s / 500ms"。
//!
//! - [`E2E_ABORT_SIDECAR_GRACE`]：abort 命中后等 sidecar fake 真发 aborted
//!   done 帧（带 `e2e_fake_sidecar=true`）的最长时长；
//! - [`e2e_fake_mode_enabled`]：进程是否在 E2E fake 模式（与 sidecar 端
//!   `python/app/api/agent/stream_routes_fake.py::FAKE_E2E_MODE` 严格同
//!   口径，`STABLEDGE_E2E_FAKE_LLM == "1"` 才视为开启）。
//!
//! 生产路径绝**不**进入这两个 helper 控制的分支：`e2e_fake_mode_enabled`
//! 在普通用户启动二进制时返回 false，[`super::stream`] 的 abort 分支立刻
//! 走"synth + break"老路——行为字节级与 P10-5b 之前不变。

use std::time::Duration;

/// **P10-5b 评审收口（finding 2）**：E2E fake 模式下，abort 命中后等待
/// sidecar-originated 终结帧（带 `e2e_fake_sidecar=true`）的宽限时长。
///
/// 时序假设（与 `python/app/api/agent/stream_routes_fake.py::FAKE_STREAM_FRAME_DELAY_SEC=0.25s`
/// 对齐）：
///   - host 通过 `notify_sidecar_stream_cancel` 把 `/cancel` 注入 sidecar；
///   - sidecar fake stream 的 `cancel_event.set()` 在下一 yield 边界被命中；
///   - 最坏情况是 cancel 注入时 fake 刚 emit 完一帧、要再 sleep 250ms 才
///     回到 yield 检查；
///   - 加上 HTTP RTT、SSE buffer flush、tauri emit 转发开销；
///   - 2s 是 8 倍最坏值的安全余量，给 CI runner / 冷起 webview2 留出空间。
///
/// 超时未到则回落到 `emit_abort_done` 自合成兜底帧（无 `e2e_fake_sidecar`
/// 字段），让 spec 在 `STREAM_ABORTED_DONE_TIMEOUT_MS` 内以 timeout 失败而
/// 不是 hang 整个 case timeout。
pub(super) const E2E_ABORT_SIDECAR_GRACE: Duration = Duration::from_millis(2000);

/// **P10-5b 评审收口（finding 2）**：检测当前进程是否在 E2E fake 模式。
///
/// 与 [`python/app/api/agent/stream_routes_fake.py::FAKE_E2E_MODE`] 同口径
/// （严格 `== "1"` 比较）。host 进程的 env 由 `e2e/helpers/env.mjs::buildE2eEnv`
/// 在 wdio onPrepare / spawnTauriDriver 期注入；普通用户启动二进制时该
/// 变量不存在，本函数返回 false，host abort 走原有"立即 synth + break"
/// 老路，**生产行为字节级不变**。
pub(super) fn e2e_fake_mode_enabled() -> bool {
    matches!(std::env::var("STABLEDGE_E2E_FAKE_LLM"), Ok(ref v) if v == "1")
}

#[cfg(test)]
mod tests {
    use super::{e2e_fake_mode_enabled, E2E_ABORT_SIDECAR_GRACE};
    use std::time::Duration;

    /// **P10-5b 评审收口（finding 2）**：`e2e_fake_mode_enabled` 必须严格按
    /// `STABLEDGE_E2E_FAKE_LLM == "1"` 比较，与 sidecar 端
    /// [`FAKE_E2E_MODE`](../../../python/app/api/agent/stream_routes_fake.py)
    /// 同口径。任何其它值（含 `"true"` / `"yes"` / `"01"` / 空串 / 未设置）
    /// 一律 false——避免有人误以为"真值字符串"都生效，让生产环境意外进入
    /// abort 路径分叉。
    ///
    /// 测试以**串行写 env**实现。`std::env::set_var` 在多线程环境下不安全，
    /// 但 cargo test 默认以多线程跑 case；本测试自身串行设/取/恢复，且只读
    /// 一个变量名，与并发 case 互不干扰（最坏只是这一条 case 看到其它 case
    /// 临时设的别的变量——不影响本断言）。如果未来真的引入并发 env 测试，
    /// 这里改成 `serial_test` crate 即可。
    #[test]
    fn e2e_fake_mode_strictly_matches_one() {
        const KEY: &str = "STABLEDGE_E2E_FAKE_LLM";
        let original = std::env::var(KEY).ok();

        // SAFETY: 单线程同步序列；恢复见函数尾部
        unsafe {
            std::env::remove_var(KEY);
        }
        assert!(!e2e_fake_mode_enabled(), "未设置时必须为 false");

        for v in ["", "0", "true", "TRUE", "yes", "01", " 1", "1 "] {
            unsafe {
                std::env::set_var(KEY, v);
            }
            assert!(
                !e2e_fake_mode_enabled(),
                "STABLEDGE_E2E_FAKE_LLM={v:?} 必须**不**视为开启"
            );
        }

        unsafe {
            std::env::set_var(KEY, "1");
        }
        assert!(
            e2e_fake_mode_enabled(),
            "STABLEDGE_E2E_FAKE_LLM=\"1\" 必须视为开启"
        );

        unsafe {
            match original {
                Some(ref v) => std::env::set_var(KEY, v),
                None => std::env::remove_var(KEY),
            }
        }
    }

    /// **P10-5b 评审收口（finding 2）**：宽限期常量必须落在合理区间。
    ///
    /// 下界：fake stream 单帧 sleep 0.25s + HTTP RTT + emit 转发，最坏值
    ///       约 ~500ms；常量必须显著大于此值才能稳定锁住 sidecar-originated
    ///       帧。
    /// 上界：spec 端 `STREAM_ABORTED_DONE_TIMEOUT_MS=6s` 是 abort 主断言的
    ///       上限；常量必须显著小于它，留出 spec 自身 polling 与 webdriver
    ///       round-trip 的余量。
    ///
    /// 锁字面量而非"≥某值即可"，避免有人为了赶进度直接 bump 到 5s 让 spec
    /// 假性变绿但失去 fail-fast 能力。
    #[test]
    fn e2e_abort_grace_lies_within_spec_window() {
        assert!(
            E2E_ABORT_SIDECAR_GRACE >= Duration::from_millis(1000),
            "宽限期太短可能让 sidecar 在 yield 边界还没 emit 就被 host synth 抢跑"
        );
        assert!(
            E2E_ABORT_SIDECAR_GRACE <= Duration::from_millis(3000),
            "宽限期太长会逼近 spec STREAM_ABORTED_DONE_TIMEOUT_MS=6s 的上限，挤压 spec 自身余量"
        );
    }
}
