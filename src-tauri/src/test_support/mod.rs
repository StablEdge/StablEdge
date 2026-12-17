//! crate 级测试支持（只在 `cfg(test)` 下编译，由 `lib.rs` 挂载）：放跨模块共用的测试夹具。
//! 只服务单个模块的夹具仍放在该模块自己的 `test_support` 里。

/// 全局只装一次的 tracing 捕获 + 线程本地缓冲（见模块文档）。
pub(crate) mod log_capture;
