//! crash 域路径段名 / 文件名前缀单一定义点（P7-7 PR-F 拆分）。
//!
//! 与 `state::paths` 同样遵循"裸字面量只此一处"的硬约束。`PRODUCT_DIR`
//! 单独存在于本模块的理由见 `crash/mod.rs` 的模块级注释；锁值由
//! `paths_lock_values` 单测与 `state` 侧锁值测试**双向**验证一致性，
//! 避免无声漂移。

/// 用户配置目录在 `dirs::config_dir()` 之下的产品根段。运行期数据根已统一由
/// `storage::data_root` 解析，这里只保留锁值供 `paths_lock_values` 校验目录名不漂移。
#[cfg_attr(not(test), allow(dead_code))]
pub const PRODUCT_DIR: &str = crate::product::PRODUCT_DIR;
/// 本地日志一级段，与未来 P5 滚动日志共享。
pub const LOGS: &str = "logs";
/// 模型请求记录二级段（存储域 `machine.llm_captures`），与 sidecar `capture_switch.CAPTURE_SUBDIR` 一致。
pub const LLM_CAPTURES: &str = "llm-captures";
/// crash 二级段，本模块独占。
pub const CRASH: &str = "crash";
/// 单条 crash 文件名前缀。
pub const HOST_PANIC_PREFIX: &str = "host-panic-";
/// 单条 crash 文件扩展名。
pub const LOG_EXTENSION: &str = "log";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_lock_values() {
        // 路径段名 / 文件名前缀的锁值。任何重命名都必须显式经过这条测试，
        // 同步更新文档与回滚说明，避免目录布局静默漂移。
        let expected_product_dir = if cfg!(feature = "me") {
            "StablEdge Me"
        } else {
            "StablEdge"
        };
        assert_eq!(PRODUCT_DIR, expected_product_dir);
        assert_eq!(LOGS, "logs");
        assert_eq!(CRASH, "crash");
        assert_eq!(LLM_CAPTURES, "llm-captures");
        assert_eq!(HOST_PANIC_PREFIX, "host-panic-");
        assert_eq!(LOG_EXTENSION, "log");
    }
}
