//! `git_status` 节流（单飞缓存 + 加载并发上限）的阈值。
//!
//! 独立成文件：`constants.rs` 已接近常量文件行数上限。

use std::time::Duration;

/// 同一仓库的状态结果在这段时间内直接复用：状态栏聚焦、文件树、工具结果节流会在
/// 一两秒内对同一仓库连发多次，每次都起 7～8 个 git 子进程会把宿主拖慢。
pub const STATUS_CACHE_TTL: Duration = Duration::from_millis(1500);

/// 同时在跑的状态加载数（每次加载内部还会并发起多个 git 子进程）。
/// 超出的只排队等待，不拒绝、不计入单个 git 子进程的超时。
pub const STATUS_LOAD_MAX_CONCURRENCY: usize = 4;

/// 排队等待超过这个时长才记一条 debug，避免正常排队刷日志。
pub const STATUS_QUEUE_LOG_THRESHOLD: Duration = Duration::from_secs(1);
